// Version declarations are append-only. Never delete/recreate a database on upgrade failure.
export const v1Stores = {
 normalRecords: '[profileId+id],profileId',
 vaultEnvelopes: '[profileId+id],profileId',
 normalChunks: '[profileId+id],[profileId+recordId],profileId',
 blobManifest: '[profileId+id],[profileId+recordId],profileId',
 blobChunks: '[profileId+id+offset],[profileId+id],profileId',
 jobs: '[profileId+id],[profileId+recordId],profileId',
 settings: 'key',
 keyEnvelopes: '[profileId+id],profileId',
 revisions: '[profileId+id+revision],[profileId+id],profileId',
 indexState: '[profileId+id],profileId',
 outbox: '[profileId+id],profileId',
 audit: '[profileId+id],profileId',
 chatThreads: '[profileId+id],profileId',
 chatMessages: '[profileId+id],profileId',
 mutationJournal: '[profileId+operationId],[profileId+id],profileId',
 datasetManifest: '[profileId+id],profileId',
 reverseLineage: '[profileId+sourceId+sourceRevision+targetId],[profileId+sourceId],[profileId+targetId]',
 dirty: '[profileId+id],profileId,[profileId+sequence]',
 receipts: '[profileId+operationId],profileId',
 budgets: '[profileId+id],profileId',
};

export const v2Stores = {
 ...v1Stores,
 drafts: '[profileId+id],[profileId+recordId],profileId',
 proposals: '[profileId+id],[profileId+recordId],profileId',
 localSummaries: '[profileId+id],[profileId+recordId],profileId',
 indexDocuments: '[profileId+id],profileId',
};

export const v3Stores={...v2Stores,normalVectors:'[profileId+id],[profileId+recordId],profileId'};

export const KNOWLEDGE_SCHEMA_VERSION=3;
