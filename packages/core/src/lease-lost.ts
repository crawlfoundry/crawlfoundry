// A worker lost its hold on a task. The next claim continues or closes it.
export class LeaseLost extends Error {}
