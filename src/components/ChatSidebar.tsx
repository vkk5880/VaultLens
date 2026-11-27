import type {NormalRecord} from '../core/storage/schema';
export function ChatSidebar({records,selected,onSelect}:{records:readonly NormalRecord[];selected:string|null;onSelect:(id:string)=>void}){
 const chats=records.filter(record=>record.metadata.kind==='chat');
 return <nav aria-label="Chat history"><h3>Chats</h3>{chats.length===0?<p>No saved chats.</p>:<ul>{chats.map(record=><li key={record.metadata.id}><button type="button" aria-current={selected===record.metadata.id?'true':undefined} onClick={()=>onSelect(record.metadata.id)}>{record.payload.title||'Untitled chat'}</button></li>)}</ul>}</nav>;
}
