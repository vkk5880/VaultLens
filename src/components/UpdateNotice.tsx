import type { UpdateStatus } from '../sw/update-coordinator';
const messages:Record<UpdateStatus,string>={
 current:'No pending update.',waiting:'Update is staged. Reopen VaultLens when the browser activates it.',
 'blocked-jobs':'Finish or cancel active work before updating.',
 'blocked-contexts':'Other contexts have not acknowledged the update. Close affected tabs safely.',
 'blocked-schema':'Update blocked: local database compatibility is not established.',
 'close-tabs':'Save your work and close all VaultLens tabs to activate the staged update.',
};
export function UpdateNotice({status}:{status:UpdateStatus}){
 return <p role="status">{messages[status]}</p>;
}
