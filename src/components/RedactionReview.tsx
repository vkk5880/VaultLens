import {useState} from 'react';
export function RedactionReview({original,question,onEdit,onReview,onCancel}:Readonly<{
 original:string;question:string;onEdit:(value:string)=>void;onReview:()=>void;onCancel:()=>void;
}>){
 const [confirmedQuestion,setConfirmedQuestion]=useState<string|null>(null);
 const confirmed=confirmedQuestion===question;
 return <section aria-label="Public question review">
  <p>Review the independent public question. Removing identifiers alone does not anonymize private facts.</p>
  <details><summary>Original private context (local only)</summary><pre>{original}</pre></details>
  <label>Public question<textarea value={question} maxLength={2048} onChange={event=>{setConfirmedQuestion(null);onEdit(event.target.value);}} /></label>
  <label><input type="checkbox" checked={confirmed} onChange={event=>setConfirmedQuestion(event.target.checked?question:null)} />Only public, nonpersonal facts remain.</label>
  <button type="button" disabled={!confirmed||!question.trim()} onClick={onReview}>Continue to exact cloud review</button>
  <button type="button" onClick={onCancel}>Cancel</button>
 </section>;
}
