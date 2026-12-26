import type { CareAction, CareReason } from './agent/content.ts'
import type { Rule } from './evidence.ts'

// What to do with a page and why, German and English. The app shows these texts and a
// task keeps them. Findings of the audit have their own (ruleText).
export const careTexts = {
  refresh: ['Auffrischen', 'Refresh'],
  merge: ['Zusammenlegung prüfen', 'Consider merging'],
  redirect: ['Weiterleitung prüfen', 'Check redirect'],
  remove: ['Links entfernen', 'Remove links'],
  leave: ['In Ruhe lassen', 'Leave as is'],
  gone_but_linked: [
    'Die Seite meldet HTTP 410. Prüfe die eingehenden Links und entferne veraltete Verweise.',
    'This page returned HTTP 410. Review the incoming links and remove outdated references.',
  ],
  missing_with_clicks: [
    'Diese Seite hatte Suchklicks und meldet HTTP 404. Prüfe, ob es ein passendes Ersatzziel gibt.',
    'This page received search clicks and returned HTTP 404. Check for a relevant replacement page.',
  ],
  shared_queries: [
    'Die Suchleistung sinkt und mehrere Seiten erscheinen für dieselbe Suchanfrage. Vergleiche ihre Suchabsicht. Eine Überschneidung allein belegt keinen Verlust.',
    'Search performance declined and multiple pages appear for the same query. Compare their intent. Overlap alone does not establish a loss.',
  ],
  fewer_clicks: [
    'Vergleiche Suchanfragen und Impressionen beider Zeiträume, bevor du den Inhalt änderst.',
    'Compare queries and impressions in both periods before changing the page.',
  ],
  lower_position: [
    'Die durchschnittliche Position ist gesunken. Vergleiche die Suchanfragen und Impressionen beider Zeiträume.',
    'The average position dropped. Compare the queries and impressions in both periods.',
  ],
  long_sentences: [
    'Teile lange Sätze an Stellen, an denen ein neuer Gedanke beginnt.',
    'Split long sentences where a new idea begins.',
  ],
  long_paragraphs: [
    'Gib jedem Abschnitt mit einem neuen Thema einen eigenen Absatz.',
    'Start a new paragraph when the subject changes.',
  ],
  no_subheadings: [
    'Gliedere längere Passagen mit aussagekräftigen Zwischenüberschriften.',
    'Break up longer passages with descriptive subheadings.',
  ],
  no_internal_links: [
    'Von den geprüften Seiten führt kein interner Link hierher. Suche einen passenden Einstieg.',
    'None of the audited pages links here. Look for a relevant page that can link to this one.',
  ],
  nothing_found: [
    'Die vorliegenden Messwerte zeigen keinen konkreten Änderungsbedarf.',
    'The available measurements suggest no specific change.',
  ],
} as const satisfies Record<CareAction | Exclude<CareReason, Rule>, readonly [string, string]>
