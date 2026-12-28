import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from app import graph


class RagGraphTests(unittest.IsolatedAsyncioTestCase):
    async def test_group_scoped_retrieval_still_generates_grounded_answer(self):
        llm = SimpleNamespace(
            ainvoke=AsyncMock(
                return_value=SimpleNamespace(
                    content="The notes say ship on Friday.",
                    response_metadata={
                        "token_usage": {
                            "prompt_tokens": 10,
                            "completion_tokens": 7,
                            "total_tokens": 17,
                        }
                    },
                )
            )
        )
        group_result = {
            "payload": {
                "groupId": "group-a",
                "documentId": "doc-a",
                "filename": "release.txt",
                "chunkIndex": 0,
                "content": "The release is scheduled for Friday.",
            },
            "score": 0.9,
        }
        with (
            patch.object(graph, "embed_query", return_value=[0.0] * 384),
            patch.object(graph, "search_group_chunks", return_value=[group_result]) as search,
            patch.object(graph, "search_group_messages", return_value=[]),
            patch.object(graph, "ChatGroq", return_value=llm),
        ):
            result = await graph.rag_graph.ainvoke(
                {
                    "org_id": "org-a",
                    "group_id": "group-a",
                    "question": "When is the release?",
                    "recent_messages": [],
                    "model": "openai/gpt-oss-20b",
                    "temperature": 0.2,
                    "max_tokens": 64,
                    "similarity_threshold": 0.5,
                    "candidate_limit": 10,
                    "context_chunk_limit": 4,
                }
            )

        self.assertEqual(search.call_args.kwargs["org_id"], "org-a")
        self.assertEqual(search.call_args.kwargs["group_id"], "group-a")
        self.assertEqual(result["answer"], "The notes say ship on Friday.")
        self.assertEqual(result["citations"][0]["documentId"], "doc-a")
        self.assertEqual(result["usage"]["totalTokens"], 17)


if __name__ == "__main__":
    unittest.main()
