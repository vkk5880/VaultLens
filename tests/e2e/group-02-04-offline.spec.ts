import {test,expect} from '@playwright/test';
test('captures, reopens and fences a local note',async({page,context})=>{
 await page.goto('/');
 const capture=page.getByRole('region',{name:'Local knowledge'});
 await expect(capture.getByText('Local storage ready.')).toBeVisible();
 await capture.getByLabel('Title',{exact:true}).fill('Synthetic note');
 await capture.getByLabel('Note',{exact:true}).fill('local-only test content');
 await capture.getByRole('button',{name:'Save note'}).click();
 await expect(capture.getByRole('button',{name:'Synthetic note (note)'})).toBeVisible();
 await page.reload();
 await expect(capture.getByRole('button',{name:'Synthetic note (note)'})).toBeVisible();
 await context.setOffline(true);
 await capture.getByRole('button',{name:'Synthetic note (note)'}).click();
 await expect(capture.getByLabel('Content')).toHaveValue('local-only test content');
 page.once('dialog',dialog=>void dialog.accept());
 await capture.getByRole('button',{name:'Delete selected record'}).click();
 await expect(capture.getByRole('button',{name:'Synthetic note (note)'})).toHaveCount(0);
 await context.setOffline(false);
});
