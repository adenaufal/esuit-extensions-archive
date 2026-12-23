import { useEffect, useRef, useState } from 'preact/hooks';
import type { Item } from '../../core/types';
import { httpsUrl } from '../../platforms/util';
import { formatDate, formatNumber, kindLabels } from '../../ui/format';

const PAGE_SIZE = 100;
const LONG_TEXT = 180;

/** Remount (via key) when the filter changes so the page resets to 1. */
export function ItemsTable({ items, caption }: { items: Item[]; caption: string }) {
  const [wanted, setPage] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const page = Math.min(wanted, pages - 1);
  const start = page * PAGE_SIZE;
  const rows = items.slice(start, start + PAGE_SIZE);

  useEffect(() => { if (scroller.current) scroller.current.scrollTop = 0; }, [page]);

  return (
    <>
      <div class="table-scroll" ref={scroller} role="region" aria-label={caption} tabIndex={0}>
        <table>
          <caption class="sr-only">{caption}</caption>
          <thead>
            <tr>
              <th scope="col">Type</th>
              <th scope="col">Author</th>
              <th scope="col">Text</th>
              <th scope="col">Date</th>
              <th scope="col">Link</th>
              <th scope="col" class="right">Likes</th>
              <th scope="col" class="right">Comments</th>
              <th scope="col" class="right">Shares</th>
              <th scope="col" class="right">Views</th>
              <th scope="col" class="right">Media</th>
            </tr>
          </thead>
          <tbody>{rows.map((item) => <Row key={item.id} item={item} />)}</tbody>
        </table>
      </div>
      {pages > 1 && (
        <nav class="pager" aria-label="Table pages">
          <button type="button" aria-disabled={page === 0} onClick={() => setPage(Math.max(0, page - 1))}>Previous</button>
          <span class="num" role="status">
            Page {formatNumber(page + 1)} of {formatNumber(pages)}, rows {formatNumber(start + 1)} to {formatNumber(start + rows.length)}
          </span>
          <button type="button" aria-disabled={page === pages - 1} onClick={() => setPage(Math.min(pages - 1, page + 1))}>Next</button>
        </nav>
      )}
    </>
  );
}

function Row({ item }: { item: Item }) {
  const { author, metrics } = item;
  const handle = author.handle ? `@${author.handle.replace(/^@/, '')}` : null;
  const who = author.name ?? handle ?? author.id;
  const authorUrl = httpsUrl(author.url);
  const url = httpsUrl(item.url);
  return (
    <tr>
      <td class="nowrap">
        {kindLabels[item.kind].one}
        {item.reaction && <span class="sub">{item.reaction}</span>}
      </td>
      <td class="author">
        {who === null ? <Unknown /> : authorUrl
          ? <a href={authorUrl} target="_blank" rel="noopener noreferrer" dir="auto">{who}</a>
          : <span dir="auto">{who}</span>}
        {author.name && handle && <span class="sub">{handle}</span>}
      </td>
      <td class="text">{item.text ? <Text text={item.text} /> : <span class="muted">No text</span>}</td>
      <td class="nowrap num">{item.createdAt ? <time dateTime={item.createdAt}>{formatDate(item.createdAt)}</time> : <Unknown />}</td>
      <td>
        {url
          ? <a class="open" href={url} target="_blank" rel="noopener noreferrer">Open<span class="sr-only"> {kindLabels[item.kind].one.toLowerCase()}{who ? ` by ${who}` : ''} in a new tab</span></a>
          : <Unknown />}
      </td>
      {[metrics.likes, metrics.comments, metrics.shares, metrics.views].map((n, i) => (
        <td key={i} class="right num">{n === null ? <Unknown /> : formatNumber(n)}</td>
      ))}
      <td class="right num">{formatNumber(item.media.length)}</td>
    </tr>
  );
}

const Unknown = () => <><span class="muted" aria-hidden="true">-</span><span class="sr-only">Not available</span></>;

function Text({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  if (text.length <= LONG_TEXT && text.split('\n').length <= 3) return <p dir="auto">{text}</p>;
  return (
    <>
      <p dir="auto" class={open ? undefined : 'clamp'}>{text}</p>
      <button type="button" class="more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show all text'}</button>
    </>
  );
}
