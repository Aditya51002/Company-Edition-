import { ChevronDown, ChevronUp, CircleDot, Gavel, HelpCircle } from 'lucide-react';
import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import Modal from '../shared/Modal.jsx';
import SourceDrawer from '../ai/SourceDrawer.jsx';
import { isSafeLink } from '../../utils/safeLink.js';
import { confirmedLine, ENDED } from '../../utils/decisions.js';
import { chatNote, citedDecisions, githubParts, isGithub, sourceTitle } from '../../utils/sources.js';

// An outside image would be fetched as soon as the answer is shown, and its address could carry chat text.
const markdownComponents = {
  img: ({ alt }) => (alt ? <span>[image: {alt}]</span> : null),
  a: ({ href, children }) => (isSafeLink(href)
    ? <a href={href} target="_blank" rel="noopener noreferrer" className="underline text-groupBlue">{children}</a>
    : <span>{children}</span>),
};

const confidenceBadgeClasses = {
  HIGH: 'border-presenceGreen text-presenceGreen bg-presenceGreen/10',
  MEDIUM: 'border-warning text-warning bg-warning/10',
  LOW: 'border-secondaryText text-secondaryText bg-background',
};

function formatTime(isoString) {
  if (!isoString) return '';
  try {
    const date = new Date(isoString);
    if (isNaN(date.getTime())) return isoString;
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return isoString;
  }
}

function AIMessage({ messageItem, documents = [] }) {
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [selectedSource, setSelectedSource] = useState(null);
  const [isExplainOpen, setIsExplainOpen] = useState(false);

  const textContent = messageItem.message || messageItem.content || '';
  const meta = messageItem.meta || messageItem.aiMetadata || {};
  const confidence = meta.confidence || { level: 'LOW', score: 0 };
  const allSources = meta.sources || meta.citations || [];
  const sources = allSources.filter((source) => !isGithub(source));
  const github = allSources.filter(isGithub);
  const note = chatNote(meta, allSources);

  const decisions = citedDecisions(sources);
  // It measures only the search. Next to a decision or an issue it would read as doubt about that.
  const showConfidence = decisions.length === 0 && github.length === 0;

  const level = confidence.level || 'LOW';
  const scorePercent =
    typeof confidence.score === 'number' && confidence.score > 0
      ? `${Math.round(confidence.score * 100)}%`
      : null;

  const badgeClass = confidenceBadgeClasses[level] || confidenceBadgeClasses.LOW;

  return (
    <div
      data-message-id={messageItem.id || messageItem._id}
      className="ml-2 w-full max-w-full rounded-sm border-2 border-aiPurple bg-[#12101b] p-3.5 shadow-ai overflow-hidden"
      style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}
    >
      {/* AI Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-aiPurple/30 pb-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 border-aiPurple bg-background text-aiPurple font-black text-sm">
            🤖
          </div>
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <p className="text-sm font-black uppercase tracking-[0.12em] text-aiPurple truncate">
              {messageItem.author?.name || meta.displayName || 'Collix AI'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Confidence Badge */}
          {showConfidence && (
            <span
              className={`rounded-sm border px-2 py-0.5 text-[10px] font-black uppercase tracking-[0.12em] ${badgeClass}`}
              title="Retrieval Quality Confidence"
            >
              Confidence {level} {scorePercent ? `${scorePercent}` : ''}
            </span>
          )}

          {/* Explain Button */}
          {sources.length > 0 && (
            <button
              type="button"
              onClick={() => setIsExplainOpen(true)}
              className="flex items-center gap-1 rounded-sm border border-aiPurple/60 bg-aiPurple/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.1em] text-aiPurple hover:bg-aiPurple/20 transition-colors"
              title="Explain answer retrieval"
            >
              <HelpCircle className="h-3 w-3" />
              <span>Explain</span>
            </button>
          )}

          <span className="text-[11px] font-bold uppercase tracking-[0.12em] text-secondaryText ml-1">
            {formatTime(messageItem.ts || messageItem.createdAt)}
          </span>
        </div>
      </div>

      {/* Render Markdown Content */}
      <div className="prose prose-invert max-w-full mt-3 text-sm leading-6 text-primaryText font-sans space-y-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_h1]:text-base [&_h1]:font-black [&_h2]:text-sm [&_h2]:font-bold [&_code]:bg-background [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:rounded [&_pre]:bg-background [&_pre]:p-3 [&_pre]:rounded [&_pre]:border [&_pre]:border-border [&_table]:w-full [&_table]:border-collapse [&_th]:border [&_th]:border-border [&_th]:p-2 [&_td]:border [&_td]:border-border [&_td]:p-2">
        <ReactMarkdown components={markdownComponents}>{textContent}</ReactMarkdown>
      </div>

      {/* What the cited decisions really say, from the app's records. It does not say that the answer read them right. */}
      {decisions.length > 0 && (
        <section className="mt-3" aria-label="Decisions this answer points to">
          <p className="text-xs font-bold text-secondaryText">Decisions this answer points to</p>
          {decisions.map(({ shown, more }, group) => (
            <div key={group} className="mt-1.5 space-y-1.5">
              {shown.map((src) => (
                <button
                  key={src.n}
                  type="button"
                  onClick={() => setSelectedSource(src)}
                  className="flex w-full items-start gap-2 rounded-sm border border-border/60 bg-background px-2 py-1.5 text-left hover:border-primaryText"
                >
                  <Gavel className="mt-1 h-3.5 w-3.5 shrink-0 text-secondaryText" aria-hidden="true" />
                  <span className="min-w-0">
                    <span className="block text-sm leading-5 text-primaryText">
                      <span className="text-secondaryText">[{src.n}]</span>{' '}
                      {ENDED[src.status] && <strong className="mr-1 border border-warning px-1 text-[10px] font-black uppercase tracking-[0.1em] text-warning">{ENDED[src.status]}</strong>}
                      {src.snippet}
                    </span>
                    <span className="block text-xs text-secondaryText">{confirmedLine(src)}</span>
                  </span>
                </button>
              ))}
              {more > 0 && <button type="button" onClick={() => setSourcesOpen(true)} className="text-xs font-bold text-secondaryText underline">and {more} more</button>}
            </div>
          ))}
        </section>
      )}
      {github.length > 0 && (
        <section className="mt-3" aria-label="From GitHub">
          <p className="text-xs font-bold text-secondaryText">From GitHub ({github[0].repo}), as it was when checked</p>
          <ul className="mt-1.5 space-y-1.5">
            {github.map((source) => {
              const { name, rest } = githubParts(source);
              return (
                <li key={source.number ?? 'lookup'} className="flex items-start gap-2 rounded-sm border border-border/60 bg-background px-2 py-1.5 text-sm leading-5 text-primaryText">
                  <CircleDot className="mt-1 h-3.5 w-3.5 shrink-0 text-secondaryText" aria-hidden="true" />
                  <span className="min-w-0">
                    {isSafeLink(source.url)
                      ? <a href={source.url} target="_blank" rel="noopener noreferrer" className="font-bold text-groupBlue underline">{name}<span className="sr-only"> (opens in a new tab)</span></a>
                      : <strong>{name}</strong>}
                    {rest}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {note && (
        <p className="mt-3 rounded-sm border border-warning bg-warning/10 px-2 py-1 text-xs font-bold text-warning">
          {note}
        </p>
      )}

      {/* Sources Collapsible Accordion */}
      {sources.length > 0 && (
        <div className="mt-4 border-t border-aiPurple/40 pt-2.5">
          <button
            type="button"
            onClick={() => setSourcesOpen((prev) => !prev)}
            aria-expanded={sourcesOpen}
            className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-[0.16em] text-aiPurple hover:text-aiPurple/80 transition-colors"
          >
            <span>Sources ({sources.length})</span>
            {sourcesOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>

          {sourcesOpen && (
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              {sources.map((src, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setSelectedSource(src)}
                  className="flex items-center gap-1 rounded-sm border border-aiPurple/60 bg-aiPurple/10 px-2.5 py-1 text-[11px] font-bold uppercase tracking-[0.12em] text-primaryText hover:bg-aiPurple/30 transition-colors text-left"
                >
                  {src.n ? <span className="text-aiPurple">[{src.n}]</span> : null}
                  <span>{sourceTitle(src)}</span>
                  {['message', 'decision'].includes(src.sourceType) && src.snippet ? (
                    <span className="max-w-64 truncate font-normal normal-case tracking-normal text-secondaryText">“{src.snippet}”</span>
                  ) : null}
                  {src.page ? <span className="text-secondaryText">• Page {src.page}</span> : null}
                  {src.chunk != null ? <span className="text-secondaryText">(Chunk {src.chunk})</span> : null}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Source Inspection Drawer */}
      {selectedSource && (
        <SourceDrawer
          isOpen={Boolean(selectedSource)}
          onClose={() => setSelectedSource(null)}
          source={selectedSource}
          documents={documents}
          groupId={messageItem.groupId}
        />
      )}

      {/* Explain Modal */}
      {isExplainOpen && (
        <Modal
          isOpen={isExplainOpen}
          onClose={() => setIsExplainOpen(false)}
          size="lg"
          sectionLabel="RAG EXPLAINABILITY"
          title="Explain AI Answer Retrieval"
          subtitle="The sources found for this answer"
        >
          <div className="space-y-4">
            {showConfidence && (
              <div className="rounded-sm border-2 border-border bg-[#0f131b] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-black uppercase tracking-[0.12em] text-primaryText">
                    Retrieval Quality Confidence
                  </span>
                  <span className={`rounded-sm border px-2 py-0.5 text-[10px] font-black uppercase tracking-[0.14em] ${badgeClass}`}>
                    {level} {scorePercent ? `(${scorePercent})` : ''}
                  </span>
                </div>
                <p className="mt-2 text-xs leading-5 text-secondaryText">
                  How closely the best matching documents and chat messages fit the question. It does not say the answer is right.
                </p>
              </div>
            )}

            <div>
              <p className="mb-2 text-[10px] font-black uppercase tracking-[0.16em] text-aiPurple">
                Retrieved Vector Chunks ({sources.length})
              </p>
              <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                {sources.map((src, idx) => (
                  <div key={idx} className="rounded-sm border-2 border-border bg-[#0f131b] p-3">
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="text-xs font-black uppercase tracking-[0.1em] text-groupBlue">
                        {src.n ? `[${src.n}] ` : ''}{sourceTitle(src)} {src.page ? `• Page ${src.page}` : ''} {src.chunk != null ? `(Chunk ${src.chunk})` : ''}
                      </span>
                      {typeof src.similarityScore === 'number' && (
                        <span className="text-[10px] font-mono font-bold text-aiPurple">
                          Match: {Math.round(src.similarityScore * 100)}%
                        </span>
                      )}
                    </div>
                    {src.snippet && (
                      <p className="mt-1 text-xs leading-5 font-mono text-secondaryText bg-background p-2 rounded-sm border border-border">
                        {src.snippet}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

export default AIMessage;
