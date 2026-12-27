import * as assert from 'assert';
import { ReportedProblems } from '../../reportedProblems';

suite('Reported problems', () => {
    test('are shown once, but again at another place or after a success', () => {
        const reported = new ReportedProblems();
        assert.ok(reported.isNew('a', 'Unexpected ","', 9, 4));
        assert.ok(!reported.isNew('a', 'Unexpected ","', 9, 4));
        assert.ok(reported.isNew('a', 'Unexpected ","', 49, 4));
        assert.ok(reported.isNew('b', 'Unexpected ","', 49, 4));
        reported.clear('a');
        assert.ok(reported.isNew('a', 'Unexpected ","', 49, 4));
    });
});
