import type { StoredProposal } from '../ceo/index.js';
import { ReviewStore } from './store.js';

/** The model name the CEO's review requests carry. */
const CEO_MODEL = 'ceo';

/**
 * Files the diagram of a stored proposal as a review request linked to it (no ticket). The request
 * is archived when the proposal is filed or rejected. Never throws: a bad diagram or a missing
 * board must not fail the CEO run.
 */
export function fileProposalDiagram(reviews: ReviewStore | undefined, stored: StoredProposal): void {
  const diagram = stored.proposal.diagram;
  if (!reviews || !diagram) return;
  try {
    reviews.create({
      fromRole: 'ceo',
      fromModel: CEO_MODEL,
      proposal: stored.id,
      title: stored.proposal.title,
      question: `Diagram for the proposal "${stored.proposal.title}": ${stored.proposal.why}`,
      files: [{ name: diagram.name, data: Buffer.from(diagram.data) }],
    });
  } catch (error) {
    console.warn(`Could not file the diagram of "${stored.proposal.title}": ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Files a diagram from a chat answer as a review request with no ticket and no proposal. */
export function fileChatDiagram(reviews: ReviewStore | undefined, title: string, diagram: { name: string; data: string }): void {
  if (!reviews) return;
  try {
    reviews.create({
      fromRole: 'ceo',
      fromModel: CEO_MODEL,
      title,
      question: `The CEO's diagram for your question: ${title}`,
      files: [{ name: diagram.name, data: Buffer.from(diagram.data) }],
    });
  } catch (error) {
    console.warn(`Could not file the CEO's diagram: ${error instanceof Error ? error.message : String(error)}`);
  }
}
