import { Block, Inline, parseMarkdown } from '@/lib/markdown';

const spans = (content: Inline[]) => content.map((s, i) => {
  let node: React.ReactNode = s.text;
  if (s.code) node = <code className="rounded bg-black/30 px-1 text-[0.85em]">{node}</code>;
  if (s.bold) node = <strong className="font-semibold text-white">{node}</strong>;
  if (s.italic) node = <em>{node}</em>;
  if (s.href) node = <a href={s.href} target="_blank" rel="noopener noreferrer" className="text-emerald-400 hover:underline">{node}</a>;
  return <span key={i}>{node}</span>;
});

const render = (block: Block, key: number) => {
  if (block.type === 'code') return <pre key={key} className="overflow-x-auto rounded bg-black/30 p-2 text-xs">{block.text}</pre>;
  if (block.type === 'heading') {
    return <p key={key} role="heading" aria-level={Math.min(block.level + 1, 6)} className={`pt-2 font-semibold text-white ${block.level <= 2 ? 'text-base' : 'text-sm'}`}>{spans(block.content)}</p>;
  }
  if (block.type === 'item') {
    return <p key={key} className={`flex gap-2 ${block.depth ? 'pl-6' : 'pl-1'}`}><span aria-hidden="true">•</span><span>{spans(block.content)}</span></p>;
  }
  return <p key={key}>{spans(block.content)}</p>;
};

/** Release notes and the change log, readable. */
export function Markdown({ source, className = '' }: { source: string; className?: string }) {
  return <div className={`space-y-1 break-words text-sm text-gray-300 ${className}`}>{parseMarkdown(source).map(render)}</div>;
}
