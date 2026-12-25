from langchain_groq import ChatGroq
from pydantic import BaseModel, Field

from app.config import settings


class WorkspaceBehavior(BaseModel):
    identity: str = Field(description="Brief single-sentence persona identity statement")
    expertise: list[str] = Field(default_factory=list, description="3 key domain skills")
    tone: str = Field(default="Professional & Collaborative")
    responseStyle: str = Field(default="Balanced")
    rules: list[str] = Field(default_factory=list, description="3 workspace-specific rules")
    customInstructions: str = Field(default="")


def compile_behavior_to_prompt(behavior: dict, capabilities: dict, metadata: dict) -> str:
    lines = [
        "# Workspace AI Identity & Directives",
        f"Identity: {behavior.get('identity') or 'Workspace Assistant'}",
    ]
    if behavior.get("tone"):
        lines.append(f"Tone: {behavior['tone']}")
    if behavior.get("responseStyle"):
        lines.append(f"Response Style: {behavior['responseStyle']}")
    if behavior.get("expertise"):
        lines.append("\n## Core Expertise")
        lines.extend(f"- {item}" for item in behavior["expertise"])
    if behavior.get("rules"):
        lines.append("\n## Workspace Specific Rules")
        lines.extend(f"- {rule}" for rule in behavior["rules"])
    if behavior.get("customInstructions"):
        lines.append("\n## Custom Guidance")
        lines.append(behavior["customInstructions"])

    active_caps = [
        k for k, v in (capabilities or {}).items()
        if (v if isinstance(v, bool) else isinstance(v, dict) and v.get("enabled"))
    ]
    forbidden_caps = [
        k for k, v in (capabilities or {}).items()
        if not (v if isinstance(v, bool) else isinstance(v, dict) and v.get("enabled"))
    ]
    if active_caps:
        lines.append("\n## Allowed Capabilities")
        lines.extend(f"- Authorized: {cap}" for cap in active_caps)
    if forbidden_caps:
        lines.append("\n## Forbidden Capabilities")
        lines.extend(f"- Forbidden: {cap}" for cap in forbidden_caps)
    lines.append("\n## Workspace Policy & Violation Handling")
    lines.append("If a user requests any forbidden capability, politely refuse. Do NOT attempt partial compliance.")

    if metadata:
        lines.append("\n## Workspace Context")
        for key, label in [
            ("industry", "Industry"),
            ("experienceLevel", "Experience Level"),
            ("preferredLanguage", "Preferred Language"),
            ("timezone", "Timezone"),
        ]:
            if metadata.get(key):
                lines.append(f"- {label}: {metadata[key]}")

    return "\n".join(lines)


async def generate_workspace_prompt(ai_config: dict) -> dict:
    domain = ai_config.get("workspaceDomain") or "general"
    persona = ai_config.get("persona") or "mentor"
    style = ai_config.get("responseStyle") or "balanced"
    mode = ai_config.get("defaultMode") or "hybrid"
    extra = ai_config.get("additionalInstructions") or ""

    behavior = {
        "identity": f"Workspace Assistant specializing in {domain} as a {persona}.",
        "expertise": [domain, persona],
        "tone": "Professional & Collaborative",
        "responseStyle": style,
        "rules": ["Focus on domain best practices", "Provide actionable insights"],
        "customInstructions": extra,
    }

    if settings.groq_api_key:
        try:
            llm = ChatGroq(
                api_key=settings.groq_api_key,
                model=settings.groq_model,
                temperature=0.2,
                max_tokens=512,
            ).with_structured_output(WorkspaceBehavior)
            prompt = (
                "You are an expert AI Workspace Architect. Generate structured behavior for a workspace AI assistant.\n"
                f"Workspace Domain: {domain}\nPersona Role: {persona}\nResponse Style: {style}\n"
                f"Default Mode: {mode}\nAdditional Instructions: {extra or 'None'}\n"
                "Generate ONLY workspace-specific behavior; omit global safety, markdown, or citation policies."
            )
            parsed = await llm.ainvoke(prompt)
            behavior = parsed.model_dump()
        except Exception:
            pass

    compiled = compile_behavior_to_prompt(
        behavior,
        ai_config.get("capabilities") or {},
        ai_config.get("metadata") or {},
    )
    return {
        "behavior": behavior,
        "compiledPrompt": compiled,
        "generator": {"provider": "groq", "model": settings.groq_model, "version": "2026-08"},
    }
