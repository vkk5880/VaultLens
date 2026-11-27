import { tokenize } from './fallback-index';
export const INDEX_VERSION=2;
export const INDEX_SQL=[
 'CREATE TABLE IF NOT EXISTS chunks(id TEXT PRIMARY KEY, recordId TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL)',
 'CREATE INDEX IF NOT EXISTS chunks_record ON chunks(recordId,revision)',
 'CREATE VIRTUAL TABLE IF NOT EXISTS lexical USING fts5(id UNINDEXED, body, tokenize="unicode61 remove_diacritics 0")',
] as const;
export function ftsQuery(text:string):string {
 if(text.length>512)throw new Error('INVALID_INPUT');
 return tokenize(text).slice(0,32).map(t=>'"'+t.replace(/"/g,'""')+'"').join(' AND ');
}
