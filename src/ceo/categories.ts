/** The kinds of work the CEO labels a proposal with; `ceo.auto_approve` lists the ones that file themselves. */
export const PROPOSAL_CATEGORIES = ['tests', 'docs', 'greybox', 'small-fix', 'other'] as const;
export type ProposalCategory = (typeof PROPOSAL_CATEGORIES)[number];
