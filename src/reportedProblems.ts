/** Remembers the last problem shown per document, so format-on-save does not repeat it. */
export class ReportedProblems {
    private readonly latest = new Map<string, string>();

    /** Returns whether this problem differs from the last one shown for the document. */
    public isNew(document: string, reason: string, line: number, column: number): boolean {
        const problem = `${line}:${column}:${reason}`;
        const isNew = this.latest.get(document) !== problem;
        this.latest.set(document, problem);
        return isNew;
    }

    public clear(document: string): void {
        this.latest.delete(document);
    }
}
