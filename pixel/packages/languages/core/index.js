const path = require("node:path");

module.exports = path.dirname(require.resolve(`@zenbu-labs/pixel-languages-${process.platform}-${process.arch}/package.json`));
