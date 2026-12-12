import { spec } from '@cxl/spec';

export default spec('element suite', s => {
	s.testElement('button', t => {
		t.figure('parallel-duplicate', '<button>Save</button>');
	});
});
