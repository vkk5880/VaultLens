import type {LocalWorkspace} from '../core/knowledge/local-workspace';
import type {NormalRecord} from '../core/storage/schema';

type RawSearchView=Awaited<ReturnType<LocalWorkspace['search']>>;
export type LocalSearchHit=Omit<RawSearchView['results'][number],'kind'>&{kind?:NormalRecord['metadata']['kind']};
export type LocalSearchView=Omit<RawSearchView,'results'>&{results:LocalSearchHit[]};

export function matchesSearchRevision(hit:LocalSearchHit,record:NormalRecord|null):boolean{
 return !!record&&record.metadata.id===hit.id&&record.metadata.revision===hit.revision&&
  record.metadata.policy.version===hit.policyVersion&&record.metadata.state==='active';
}

export function LocalSearchResults({view,onOpen}:{view:LocalSearchView;onOpen:(hit:LocalSearchHit)=>void}){
 return <section aria-label="Local search results">
  <h3>Search results</h3>
  <p>{view.engine==='sqlite-fts5'?'SQLite full-text search':'Local lexical search'}</p>
  {view.status==='partial'&&<p role="status">Results are partial. Some records may not be shown.</p>}
  {view.snippetsTruncated&&<p>Some excerpts are shortened.</p>}
  {!view.results.length&&<p>{view.status==='partial'?'No matches in the available subset.':'No matching records.'}</p>}
  <ul>{view.results.map(hit=><li key={hit.id}>
   <button type="button" onClick={()=>onOpen(hit)}>{hit.title||'Untitled'}{hit.kind?' ('+hit.kind+')':''}</button>
   <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{hit.text}</p>
   <small>Revision {hit.revision}</small>
  </li>)}</ul>
  {view.conflictingFacts.length>0&&<section aria-label="Potential fact conflicts"><h4>Conflicting values found</h4><ul>{view.conflictingFacts.map(([subject,predicate],index)=><li key={index}>{subject} · {predicate}</li>)}</ul></section>}
  {view.nextCursor&&<p>More results exist. Refine the search to narrow this view.</p>}
 </section>;
}
