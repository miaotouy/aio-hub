export abstract class Utf8LineDecoder<T> {
  private readonly decoder = new TextDecoder();
  private readonly fragments: string[] = [];
  private pendingCR = false;
  private finished = false;

  push(chunk: Uint8Array): T[] {
    if (this.finished) {
      throw new Error("Cannot push data after the decoder has finished");
    }
    return this.drain(this.decoder.decode(chunk, { stream: true }), false);
  }

  finish(): T[] {
    if (this.finished) return [];
    this.finished = true;
    return this.drain(this.decoder.decode(), true);
  }

  protected abstract onLine(line: string): T[];

  protected abstract onFinish(): T[];

  private takeLine(tail: string): string {
    if (!this.fragments.length) return tail;
    this.fragments.push(tail);
    const line = this.fragments.join("");
    this.fragments.length = 0;
    return line;
  }

  private drain(text: string, final: boolean): T[] {
    // Only the trailing CR needs another chunk to distinguish CR from CRLF.
    if (this.pendingCR) text = "\r" + text;
    this.pendingCR = !final && text.endsWith("\r");
    if (this.pendingCR) text = text.slice(0, -1);

    const output: T[] = [];
    const breaks = /\r\n|[\r\n]/g;
    let start = 0;
    let match: RegExpExecArray | null;
    while ((match = breaks.exec(text)) !== null) {
      output.push(
        ...this.onLine(this.takeLine(text.slice(start, match.index)))
      );
      start = breaks.lastIndex;
    }
    if (start < text.length) this.fragments.push(text.slice(start));
    if (final) {
      if (this.fragments.length) output.push(...this.onLine(this.takeLine("")));
      output.push(...this.onFinish());
    }
    return output;
  }
}
