const fs = require('fs');
const path = require('path');
const { createGenerator } = require('ts-json-schema-generator');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const EVENTS_SOURCE = path.resolve(
  PROJECT_ROOT,
  'src/core/events/types/domain-events.ts',
);
const TSCONFIG_PATH = path.resolve(PROJECT_ROOT, 'tsconfig.json');
const OUTPUT_DIR = path.resolve(PROJECT_ROOT, 'schemas/events');

function ensureOutputDir() {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

function generateSchema() {
  const config = {
    path: EVENTS_SOURCE,
    tsconfig: TSCONFIG_PATH,
    type: 'DesignDocEvents',
    skipTypeCheck: true,
    expose: 'export',
    additionalProperties: true,
    jsDoc: 'extended',
    topRef: true,
  };
  const generator = createGenerator(config);
  return generator.createSchema(config.type);
}

function main() {
  ensureOutputDir();

  const schema = generateSchema();

  const outputPath = path.join(OUTPUT_DIR, 'design-doc-events.schema.json');
  fs.writeFileSync(outputPath, `${JSON.stringify(schema, null, 2)}\n`, 'utf8');
  console.log(
    `Design doc event schema written to ${path.relative(PROJECT_ROOT, outputPath)}`,
  );
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
