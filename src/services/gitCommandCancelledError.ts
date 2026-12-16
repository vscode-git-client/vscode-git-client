export class GitCommandCancelledError extends Error {
  constructor(message = 'Git command cancelled') {
    super(message);
    this.name = 'GitCommandCancelledError';
  }
}