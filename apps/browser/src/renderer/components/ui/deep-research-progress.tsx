import { Check, Circle, Globe, Loader2 } from 'lucide-react';

export interface ResearchSource {
  id: string;
  title: string;
  domain: string;
  status: 'queued' | 'reading' | 'read' | 'skipped';
  sections?: string[];
}

export interface ResearchSection {
  id: string;
  title: string;
  status: 'queued' | 'writing' | 'done';
  cites?: string[];
}

export interface DeepResearchProgressProps {
  question: string;
  agent: {
    id: string;
    name: string;
    model?: string;
  };
  sources: ResearchSource[];
  sections: ResearchSection[];
  elapsed: number;
  status: 'running' | 'done';
}

export function DeepResearchProgress({
  question,
  agent,
  sources,
  sections,
  elapsed,
  status,
}: DeepResearchProgressProps) {
  return (
    <div className="intra-research">
      <div className="intra-research__head">
        <div className="intra-research__title">
          {status === 'running' ? (
            <Loader2 size={14} className="intra-spin" aria-hidden="true" />
          ) : (
            <Check size={14} aria-hidden="true" />
          )}
          <span>{question}</span>
        </div>
        <div className="intra-research__meta">
          <span>{agent.name}</span>
          {agent.model ? <span>· {agent.model}</span> : null}
          <span>· {elapsed}s</span>
        </div>
      </div>

      <div className="intra-research__grid">
        <div className="intra-research__col">
          <div className="intra-research__label">Sources ({sources.length})</div>
          {sources.map((src) => (
            <div key={src.id} className={['intra-research__row', `is-${src.status}`].join(' ')}>
              <Globe size={12} aria-hidden="true" />
              <span className="intra-research__row-title">{src.title}</span>
              <span className="intra-research__row-domain">{src.domain}</span>
              <span className="intra-research__row-state">
                {src.status === 'reading' ? (
                  <Loader2 size={11} className="intra-spin" />
                ) : src.status === 'read' ? (
                  <Check size={11} />
                ) : (
                  <Circle size={9} />
                )}
              </span>
            </div>
          ))}
        </div>

        <div className="intra-research__col">
          <div className="intra-research__label">Pipeline</div>
          {sections.map((sec) => (
            <div key={sec.id} className={['intra-research__row', `is-${sec.status}`].join(' ')}>
              <span className="intra-research__row-state">
                {sec.status === 'writing' ? (
                  <Loader2 size={11} className="intra-spin" />
                ) : sec.status === 'done' ? (
                  <Check size={11} />
                ) : (
                  <Circle size={9} />
                )}
              </span>
              <span className="intra-research__row-title">{sec.title}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
