/**
 * Feeds text to a scanner in chunks of any size. A token split across chunks is held back
 * until the rest arrives, so scanners only ever see complete tokens.
 */
export abstract class ChunkScanner {
    private carry = '';
    private pending: string[] = [];
    private pendingLength = 0;
    /** Offset of the current buffer from the start of the input. */
    protected base = 0;

    public write(chunk: string): void {
        this.pending.push(chunk);
        this.pendingLength += chunk.length;
        // Waiting until the new text is at least as long as the held-back text keeps very long
        // tokens linear: each rescan at least doubles the buffer.
        if (this.pendingLength >= this.carry.length) {
            this.process(false);
        }
    }

    public end(): void {
        this.process(true);
        this.finish();
    }

    /** Text held back because its token is not complete yet. */
    public get unfinished(): string {
        return this.carry + this.pending.join('');
    }

    /**
     * Consumes complete tokens and returns how much of the buffer was used.
     * When `isLast` is true, no more text will follow.
     */
    protected abstract scan(buffer: string, isLast: boolean): number;

    protected abstract finish(): void;

    private process(isLast: boolean): void {
        const buffer = this.carry + this.pending.join('');
        this.pending = [];
        this.pendingLength = 0;
        const consumed = this.scan(buffer, isLast);
        this.carry = buffer.slice(consumed);
        this.base += consumed;
    }
}
