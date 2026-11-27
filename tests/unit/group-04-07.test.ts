import {describe,it,expect} from 'vitest';
import {publicQuestion,rewriteSchema} from '../../src/core/ai/redaction';
describe('04.07 public candidate guard',()=>{
 it.each(['name@example.com','password: secret','https://example.com/?token=private','+91 99999 99999'])('rejects obvious private data',value=>expect(publicQuestion(value,[])).toBe(false));
 it('rejects explicit omissions and uncertain candidate',()=>{
  expect(publicQuestion('What happened at Alpha Lab?',['Alpha Lab'])).toBe(false);
  expect(rewriteSchema.safeParse({question:'Public policy?',independent:true,uncertain:true}).success).toBe(false);
  expect(publicQuestion('What is a public reimbursement policy?',[])).toBe(true);
 });
});
