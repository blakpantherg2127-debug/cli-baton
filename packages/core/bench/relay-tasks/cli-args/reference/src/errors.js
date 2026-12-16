export class ArgError extends Error {
  constructor(message, code, option) {
    super(message);
    this.name = "ArgError";
    this.code = code;
    this.option = option;
  }
}
