import {kind} from '../core/contracts/domain';
import type {NormalRecord} from '../core/storage/schema';
import type {SearchIntent} from '../core/knowledge/search-filters';
export type BrowserFilters={kind:'all'|Exclude<NormalRecord['metadata']['kind'],'secret'>;from:string;before:string;egress:'all'|NormalRecord['metadata']['policy']['egress']};
export const defaultBrowserFilters:BrowserFilters={kind:'all',from:'',before:'',egress:'all'};
export function browserQuery(text:string,filters:BrowserFilters):Partial<SearchIntent>{
 const date=(value:string)=>value?new Date(value+'T00:00:00.000Z').toISOString():undefined;
 const from=date(filters.from),before=date(filters.before);
 return {text,kinds:filters.kind==='all'?[]:[filters.kind],...(from?{updatedFrom:from}:{}),...(before?{updatedBefore:before}:{}),expandLinked:true,sort:text?'relevance':'updated',...(filters.egress==='all'?{}:{egress:filters.egress})};
}
export function KnowledgeBrowser({query,filters,onQuery,onFilters,onSearch,onReset}:{query:string;filters:BrowserFilters;onQuery:(value:string)=>void;onFilters:(value:BrowserFilters)=>void;onSearch:()=>void;onReset:()=>void}){
 return <form onSubmit={e=>{e.preventDefault();onSearch();}}>
 <label>Search local knowledge<input value={query} maxLength={512} onChange={e=>onQuery(e.target.value)}/></label>
 <label>Kind<select value={filters.kind} onChange={e=>onFilters({...filters,kind:e.target.value as BrowserFilters['kind']})}><option value="all">All kinds</option>{kind.options.filter(k=>k!=='secret').map(k=><option key={k} value={k}>{k}</option>)}</select></label>
 <label>Updated on or after (UTC)<input type="date" value={filters.from} onChange={e=>onFilters({...filters,from:e.target.value})}/></label>
 <label>Updated before (UTC)<input type="date" value={filters.before} onChange={e=>onFilters({...filters,before:e.target.value})}/></label>
 <label>Declared record policy<select value={filters.egress} onChange={e=>onFilters({...filters,egress:e.target.value as BrowserFilters['egress']})}><option value="all">All policies</option><option value="NEVER">Local only</option><option value="CIPHERTEXT_ONLY">Ciphertext only</option><option value="APPROVED_CLOUD">Reviewed cloud eligibility</option></select></label>
 <button type="submit">Search</button><button type="button" onClick={onReset}>Reset filters</button>
 </form>;
}
