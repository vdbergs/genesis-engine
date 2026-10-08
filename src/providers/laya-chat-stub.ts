/** Test helper: the Ollama `/api/chat` reply a stubbed Laya sends for a score or a yes/no question. */

export function layaChatReply(
  init: RequestInit | undefined,
  answers: { score: number; scoreProbability: number; noulProbability: number },
): Response {
  const request = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
  const asksScore = request.messages.some((message) => message.content.includes('"score"'));
  const answer = asksScore
    ? { score: answers.score, probability: answers.scoreProbability }
    : { probability: answers.noulProbability };
  return Response.json({ message: { role: 'assistant', content: JSON.stringify(answer) } });
}
