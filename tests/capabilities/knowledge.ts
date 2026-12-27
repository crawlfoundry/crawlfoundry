import { sample } from '@crawlfoundry/contracts/agent/knowledge-api'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { storeDocument, trashService } from '@crawlfoundry/core'
import type { PlainTexts, Prepared } from './prepared.ts'

const shipped = 'the SEO reference, which is part of the release'
export const plainTexts: PlainTexts = {
  ...Object.fromEntries(
    ['topics', 'topic', 'chapter', 'rule', 'rules', 'search', 'skills', 'skill'].map((name) => [
      'knowledge.' + name,
      { '': shipped },
    ]),
  ),
  'knowledge.export_text': {
    name: 'the file name this server builds',
    type: 'a media type from a fixed list',
  },
  'knowledge.remember': { title: 'what this call itself sent' },
}

export async function prepare({ admin, app, owner, site }: Prepared) {
  for (const [id, title] of [
    [sample.document, 'Versand'],
    [sample.second, 'Rückgabe'],
    [sample.deleted, 'Altes Lager'],
    [sample.spare, 'Alte Preise'],
  ] as const)
    await storeDocument(app, owner, site, {
      ...{ id: DocumentId.parse(id), version: null, title, maximumCents: 0 },
      body: {
        ...{ kind: 'note', category: 'fact', chamber: 'client', content: title + ' im Shop.' },
        ...{ origin: null, tags: [], reviewed: id === sample.document || id === sample.second },
      },
    })
  await trashService(app).put(owner, site, { kind: 'knowledge.document', items: [sample.deleted] })
  // Plays the worker: an ordered page is there at once.
  await admin.query(`INSERT INTO app.service_check(name,ready,seen) VALUES('site_crawl',true,extract(epoch FROM now())*1000+3600000)
    ON CONFLICT(name) DO UPDATE SET ready=true,seen=excluded.seen`)
  await admin.query(`CREATE FUNCTION jobs.sample_page() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
     NEW.state='done';
     NEW.output=jsonb_build_object('url',NEW.origin||NEW.path,'title','Versand','description','','text','Der Versand dauert zwei Tage.');
     NEW.origin=NULL; NEW.path=NULL;
     RETURN NEW;
    END $$`)
  await admin.query(
    'CREATE TRIGGER sample_page BEFORE INSERT ON jobs.company_page FOR EACH ROW EXECUTE FUNCTION jobs.sample_page()',
  )
}
