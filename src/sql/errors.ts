/** A place in the SQL text. Lines and columns count from 1. */
export interface Position {
  line: number;
  column: number;
}

/** A problem with the statement itself, pointing at where it is. */
export class SqlError extends Error {
  readonly position: Position;

  constructor(message: string, position: Position) {
    super(`${message} (line ${position.line}, column ${position.column})`);
    this.name = 'SqlError';
    this.position = position;
  }
}
