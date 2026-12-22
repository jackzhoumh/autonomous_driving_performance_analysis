import { readFileSync } from 'node:fs';

// The release bundler inlines this same descriptor set into the conversion Worker.
export default readFileSync(new URL('../../third_party/cyber-record/src/cyber_record/century_planning_roots.pb', import.meta.url));
