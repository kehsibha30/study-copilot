// Helpers for honest accuracy tests. Hiding a page must not hide questions printed on the same page as the key.

export type PageQuestion = { n: number; page: number };

// Questions that would disappear if whole pages were dropped. Page 16 of the Allen sample holds Q75-80 and the key.
export function questionsLostByHidingPages(questions: PageQuestion[], hidePages: number[]): number[] {
  const hide = new Set(hidePages);
  return questions.filter((q) => hide.has(q.page)).map((q) => q.n);
}

// A key printed on a page that also holds questions should be covered, not used as a reason to drop the page.
export function shouldCoverKeyOnly(questions: PageQuestion[], keyPage: number): boolean {
  return questions.some((q) => q.page === keyPage);
}

export function pagesSafeToDrop(questions: PageQuestion[], hidePages: number[]): { drop: number[]; keepBecauseQuestions: number[] } {
  const drop: number[] = [];
  const keepBecauseQuestions: number[] = [];
  for (const page of hidePages) {
    if (shouldCoverKeyOnly(questions, page)) keepBecauseQuestions.push(page);
    else drop.push(page);
  }
  return { drop, keepBecauseQuestions };
}
