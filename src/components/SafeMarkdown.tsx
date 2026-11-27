import {createElement,Fragment} from 'react';
import {parseSafeMarkdown,safeInline} from '../core/policy/safe-content';

function inline(text:string){return safeInline(text).map((part,i)=>part.kind==='text'?<Fragment key={i}>{part.text}</Fragment>:createElement(part.kind==='emphasis'?'em':part.kind,{key:i},part.text));}

/** No active links, images, HTML, SVG, scripts, remote assets or transfer actions. */
export function SafeMarkdown({text}:{text:string}){
 const blocks=parseSafeMarkdown(text);
 if(!blocks)return <p role="status">Content exceeds the local preview limit.</p>;
 return <div aria-label="Markdown preview" style={{overflowWrap:'anywhere'}}>
  {blocks.map((block,index)=>{
   switch(block.kind){
    case 'heading':return createElement('h'+Math.min(6,block.level+2),{key:index},inline(block.text));
    case 'code':return <pre key={index} style={{overflowX:'auto'}}><code>{block.text}</code></pre>;
    case 'paragraph':return <p key={index} style={{whiteSpace:'pre-wrap'}}>{inline(block.text)}</p>;
    case 'list':{
     const Tag=block.ordered?'ol':'ul';
     return <Tag key={index}>{block.items.map((item,i)=><li key={i}>{inline(item)}</li>)}</Tag>;
    }
    case 'table':return <div key={index} style={{overflowX:'auto'}}><table>
     <thead><tr>{block.header.map((cell,i)=><th key={i} scope="col">{inline(cell)}</th>)}</tr></thead>
     <tbody>{block.rows.map((row,i)=><tr key={i}>{row.map((cell,j)=><td key={j}>{inline(cell)}</td>)}</tr>)}</tbody>
    </table></div>;
   }
  })}
 </div>;
}
