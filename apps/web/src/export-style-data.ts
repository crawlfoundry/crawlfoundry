export const choices = [
  { style: 1, title: 'orgPdfList', note: 'orgPdfListNote' },
  { style: 2, title: 'orgPdfSlides', note: 'orgPdfSlidesNote' },
  { style: 3, title: 'orgPdfReport', note: 'orgPdfReportNote' },
] as const
export const pdfStyleName = (value: string) =>
  choices.find((choice) => String(choice.style) === value)?.title
