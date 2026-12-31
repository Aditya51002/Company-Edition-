import { Bot } from 'lucide-react';
import { useEffect, useRef } from 'react';

// The people to choose from while typing after an @. The text box keeps the focus and handles the keys.
function MentionList({ id, options, selected, onChoose }) {
  const selectedRef = useRef(null);
  // Braces: newer browsers return a promise here, which React would take for a cleanup function.
  useEffect(() => { selectedRef.current?.scrollIntoView({ block: 'nearest' }); }, [selected]);

  return (
    <ul id={id} role="listbox" aria-label="Mention someone" className="scroll-panel absolute bottom-full left-0 z-40 mb-2 max-h-56 w-full max-w-sm overflow-y-auto border-2 border-border bg-[#0f131b] shadow-group">
      {options.map((option, index) => (
        // Pressing must not take the focus from the text box: on a phone that would close the keyboard and this list.
        <li
          key={option.id || 'ai'}
          id={`${id}-${index}`}
          ref={index === selected ? selectedRef : null}
          role="option"
          aria-selected={index === selected}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onChoose(option)}
          className={`flex min-h-11 cursor-pointer items-center gap-2 px-3 py-2 text-sm text-primaryText hover:bg-white/5 ${index === selected ? 'bg-groupBlue/30 outline outline-2 -outline-offset-2 outline-groupBlue' : ''}`}
        >
          {option.isAi && <Bot className="h-4 w-4 shrink-0 text-aiPurple" aria-hidden="true" />}
          <span className="min-w-0 truncate font-bold">{option.name}</span>
          <span className="min-w-0 shrink-0 truncate text-xs text-secondaryText">{option.isAi ? 'Ask Collix AI' : option.loginId}</span>
        </li>
      ))}
    </ul>
  );
}

export default MentionList;
