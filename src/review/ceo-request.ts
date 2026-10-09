import type { StoredProposal } from '../ceo/index.js';
import type { Spec } from '../ceo/spec.js';
import { ReviewStore, type ReviewRequest } from './store.js';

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

/** Files the artist's plan of a CEO spec as a blocking review request the owner approves or sends back. */
export function fileSpecPlan(reviews: ReviewStore, spec: Spec, file: { name: string; data: Buffer }): ReviewRequest {
  const title = spec.summary.length > 80 ? `${spec.summary.slice(0, 77)}...` : spec.summary;
  return reviews.create({
    fromRole: 'ceo',
    fromModel: CEO_MODEL,
    title,
    question: `Plan for "${title}". Approve it and the CEO files the ticket with this picture; otherwise say what to change and the artist redraws it.`,
    blocking: true,
    spec: spec.id,
    files: [file],
  });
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
