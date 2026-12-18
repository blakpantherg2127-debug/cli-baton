# The relay's checks on real projects' own history

The last 100 commits (no merges) of each project, each read as if an agent had just made it.
The maintainers accepted every one of them.

## Checks that refuse a done

| check | denque (95) | gyp-next (100) | lunr.js (100) | mnemonist (100) |
| --- | --- | --- | --- | --- |
| credential in the code | 0 | 0 | 0 | 0 |
| build or tool output committed | 0 | 0 | 0 | 0 |
| editor or patch leftovers | 0 | 0 | 0 | 0 |
| debugger stop | 0 | 0 | 1 (1%) | 0 |
| very large file | 0 | 0 | 0 | 0 |
| line endings converted | 0 | 0 | 0 | 0 |
| file mode disagrees | 0 | 0 | 0 | 0 |
| path from this machine | 0 | 0 | 0 | 0 |
| focused test | 0 | 0 | 0 | 1 (1%) |

- **lunr.js, debugger stop:** 4bec556d "Add query string support for presence modifiers": `{"file":"test/query_parser_test.js","line":119,"text":"debugger"}`
- **mnemonist, focused test:** c63a1e5b "Just need to inverse left/right": `{"file":"test/vp-tree.js","line":85,"text":"it.only('should properly build the tree.', function() {"}`

## Notes added to the summary

| check | denque (95) | gyp-next (100) | lunr.js (100) | mnemonist (100) |
| --- | --- | --- | --- | --- |
| new dependencies | 3 (3%) | 2 (2%) | 4 (4%) | 3 (3%) |
| public names removed | 1 (1%) | 2 (2%) | 4 (4%) | 0 |
| linter or type check silenced | 0 | 4 (4%) | 1 (1%) | 1 (1%) |
| credential to review | 0 | 0 | 0 | 0 |
| CI configuration changed | 8 (8%) | 45 (45%) | 0 | 5 (5%) |
| placeholder code | 0 | 0 | 0 | 2 (2%) |
| debug output | 0 | 2 (2%) | 0 | 2 (2%) |
| files deleted | 4 (4%) | 2 (2%) | 2 (2%) | 1 (1%) |
| tests skipped | 0 | 4 (4%) | 1 (1%) | 1 (1%) |
| whitespace-only files | 1 (1%) | 2 (2%) | 1 (1%) | 5 (5%) |
| commented-out code | 0 | 0 | 2 (2%) | 1 (1%) |
| tests that check nothing | 1 (1%) | 0 | 0 | 0 |
| test timeouts or retries | 0 | 0 | 0 | 0 |
| missing from type declarations | 0 | 0 | 0 | 0 |
| new files nothing uses | 0 | 0 | 0 | 0 |
| fixed waits in tests | 0 | 0 | 0 | 0 |
| notes for later | 0 | 1 (1%) | 1 (1%) | 6 (6%) |
| manifest fields changed | 23 (24%) | 21 (21%) | 21 (21%) | 23 (23%) |
| tests that reach the internet | 0 | 0 | 0 | 0 |
| unseeded randomness in tests | 0 | 0 | 0 | 0 |
| new environment variables | 0 | 0 | 0 | 0 |

## Notes per commit

| project | no note | one note | two or more |
| --- | --- | --- | --- |
| denque | 59% | 40% | 1% |
| gyp-next | 25% | 66% | 9% |
| lunr.js | 69% | 27% | 4% |
| mnemonist | 60% | 34% | 6% |

## Examples of notes

- **denque, manifest fields changed:** 539105bb "2.1.0": `{"file":"package.json","field":"version","from":"2.0.1","to":"2.1.0"}`
- **denque, manifest fields changed:** a299325e "2.0.1": `{"file":"package.json","field":"version","from":"2.0.0","to":"2.0.1"}`
- **denque, manifest fields changed:** 784ad35f "2.0.0": `{"file":"package.json","field":"version","from":"1.5.1","to":"2.0.0"}`
- **denque, CI configuration changed:** f5d1e305 "ci: update test workflow triggers": `{"file":".github/workflows/testing.yaml","status":"M","notes":[]}`
- **denque, CI configuration changed:** 7505fd55 "ci: switch to github actions (#31)": `{"file":".github/workflows/testing.yaml","status":"A","notes":[]}`
- **denque, CI configuration changed:** b0fc6220 "chore: remove node 0.10 from testing": `{"file":".travis.yml","status":"M","notes":[]}`
- **denque, new dependencies:** 7505fd55 "ci: switch to github actions (#31)": `{"file":"package.json","name":"codecov","from":null,"to":"^3.8.3"}`
- **denque, new dependencies:** e2d1129c "update package.json": `{"file":"package.json","name":"benchmark","from":"^2.1.0","to":"^2.1.4"}`
- **denque, new dependencies:** 1ed40aae "fix older node version tests": `{"file":"package.json","name":"coveralls","from":"^3.0.1","to":"^2.13.1"}`
- **denque, files deleted:** 7505fd55 "ci: switch to github actions (#31)": `".travis.yml"`
- **denque, files deleted:** 92bf71a9 "remove package-lock": `"package-lock.json"`
- **denque, files deleted:** 82892100 "misc": `"package-lock.json"`
- **denque, tests that check nothing:** 46dfcb98 "fixes removing when using a negative index - fixes #21": `{"file":"test/denque.js","line":25,"name":"should handle a high volume with no out of memory exception"}`
- **denque, whitespace-only files:** 661843c1 "Misc cleanup and additional coverage/tests for PR #7": `"index.js"`
- **denque, public names removed:** 6c2c4b3a "cleanup exports": `{"name":"QueueList.peekAt","file":"index.js"}`
- **gyp-next, CI configuration changed:** 1544fde4 "chore(deps): bump the github_actions group across 1 directory with 3 updates (#3": `{"file":".github/workflows/node-gyp.yml","status":"M","notes":[]}`
- **gyp-next, CI configuration changed:** 2e65602e "chore(ci): github actions visual studio 2026 labels are deprecated (#372)": `{"file":".github/workflows/node-gyp.yml","status":"M","notes":[]}`
- **gyp-next, CI configuration changed:** 4961a00a "chore(ci): replace archived gha-setup-ninja with actively maintained version (#3": `{"file":".github/workflows/python_tests.yml","status":"M","notes":[]}`
- **gyp-next, manifest fields changed:** 224b1475 "chore(main): release 0.23.0 (#375)": `{"file":"pyproject.toml","field":"version","from":"0.22.4","to":"0.23.0"}`
- **gyp-next, manifest fields changed:** b5b1525b "chore(main): release 0.22.4 (#367)": `{"file":"pyproject.toml","field":"version","from":"0.22.3","to":"0.22.4"}`
- **gyp-next, manifest fields changed:** f644b2d1 "chore(main): release 0.22.3 (#345)": `{"file":"pyproject.toml","field":"version","from":"0.22.2","to":"0.22.3"}`
- **gyp-next, files deleted:** fa17b5a7 "chore(ci): rename commitlint configuration to .mjs (#363)": `"commitlint.config.js"`
- **gyp-next, files deleted:** 42b5e15c "ci: add nodejs integration on macos/linux (#255)": `".github/workflows/nodejs-windows.yml"`
- **gyp-next, tests skipped:** d8888e93 "fix: build precompiled headers after generated inputs (#360)": `{"file":"test/integration_test.py","line":94,"text":"self.skipTest(\"macOS-only test\")"}`
- **gyp-next, tests skipped:** fe8188c6 "fix: write pch cflags as a list instead of a map object (#355)": `{"file":"test/integration_test.py","line":100,"text":"self.skipTest(str(exc))"}`
- **gyp-next, tests skipped:** 4c8b7718 "test: add windows integration test (#335)": `{"file":"pylib/gyp/generator/ninja_test.py","line":29,"text":"@unittest.skipUnless("}`
- **gyp-next, new dependencies:** ce0da4a6 "fix(build): Use SPDX license expression (#310)": `{"file":"pyproject.toml","name":"setuptools","from":">=69.5.1","to":">=77.0.3"}`
- **gyp-next, new dependencies:** 310822c9 "chore: dependencies = setuptools for `gyp --version` on Python >= 3.12 (#256)": `{"file":"pyproject.toml","name":"setuptools","from":null,"to":">=69.5.1"}`
- **gyp-next, debug output:** 5b180d52 "fix: drop deprecated Python module pkg_resources (#333)": `{"file":"pylib/gyp/__init__.py","line":495,"text":"print(f\"v{version('gyp-next')}\")"}`
- **gyp-next, debug output:** 0eaea297 "fix: ignore failure of `GetCompilerPredefines` (#295)": `{"file":"pylib/gyp/common.py","line":455,"text":"print("}`
- **gyp-next, linter or type check silenced:** 08b2a28f "chore: ruff format Python code (#305)": `{"file":"pylib/gyp/MSVSSettings_test.py","line":1349,"text":"\"ManifestResourceFile\": \"$(IntDir)\\\\$(TargetFileName).embed.manifest.resfdsf\",  # noqa: E501"`
- **gyp-next, linter or type check silenced:** 34f4df61 "fix: Python lint import-outside-top-level ruff rule PLC0415 (#298)": `{"file":"pylib/gyp/MSVSVersion.py","line":222,"text":"from winreg import HKEY_LOCAL_MACHINE, OpenKey, QueryValueEx  # noqa: PLC0415"}`
- **gyp-next, linter or type check silenced:** fabc78ca "fix: python lint  more ruff rules (#291)": `{"file":"pylib/gyp/msvs_emulation.py","line":936,"text":"RuleShellFlags = namedtuple(\"RuleShellFlags\", [\"cygwin\", \"quote\"])  # noqa: PYI024"}`
- **gyp-next, whitespace-only files:** 08b2a28f "chore: ruff format Python code (#305)": `"pylib/gyp/MSVSNew.py"`
- **gyp-next, whitespace-only files:** fabc78ca "fix: python lint  more ruff rules (#291)": `"pylib/gyp/MSVSUtil.py"`
- **gyp-next, notes for later:** 34f4df61 "fix: Python lint import-outside-top-level ruff rule PLC0415 (#298)": `{"file":"pylib/gyp/common.py","line":587,"text":"# TODO (cclauss): Fix eq-without-hash ruff rule PLW1641"}`
- **gyp-next, public names removed:** 0eaea297 "fix: ignore failure of `GetCompilerPredefines` (#295)": `{"name":"GetCrossCompilerPredefines","file":"pylib/gyp/common.py"}`
- **gyp-next, public names removed:** 1f41df14 "Fix typos (#267)": `{"name":"GetConfiguationNodes","file":"tools/pretty_vcproj.py"}`
- **lunr.js, manifest fields changed:** aa5a878f "Build version 2.3.9": `{"file":"package.json","field":"version","from":"2.3.8","to":"2.3.9"}`
- **lunr.js, manifest fields changed:** fe1c03e0 "Build version 2.3.8": `{"file":"package.json","field":"version","from":"2.3.7","to":"2.3.8"}`
- **lunr.js, manifest fields changed:** 532d990e "Build version 2.3.7": `{"file":"package.json","field":"version","from":"2.3.6","to":"2.3.7"}`
- **lunr.js, commented-out code:** 8e119ecb "Skip tokens when pipeline function returns null": `{"file":"test/pipeline_test.js","line":150,"lines":3}`
- **lunr.js, commented-out code:** 937cd418 "Upgrade mocha": `{"file":"test/env/mocha.js","line":8382,"lines":3}`
- **lunr.js, new dependencies:** 6c5f9763 "Build version 2.3.0": `{"file":"package.json","name":"mocha","from":"3.0.x","to":"3.3.x"}`
- **lunr.js, new dependencies:** fb70cb4e "Build version 2.2.1": `{"file":"package.json","name":"mocha","from":"3.4.x","to":"3.0.x"}`
- **lunr.js, new dependencies:** 937cd418 "Upgrade mocha": `{"file":"package.json","name":"mocha","from":"3.0.x","to":"3.4.x"}`
- **lunr.js, linter or type check silenced:** 937cd418 "Upgrade mocha": `{"file":"test/env/mocha.js","line":172,"text":"/* eslint-disable no-unused-vars */"}`
- **lunr.js, tests skipped:** 937cd418 "Upgrade mocha": `{"file":"test/env/mocha.js","line":720,"text":"return common.suite.skip({"}`
- **lunr.js, public names removed:** 605eef54 "Build version 2.2.0-alpha.1": `{"name":"lunr.QueryParser.parseFieldOrTerm","file":"lunr.js"}`
- **lunr.js, public names removed:** 4bec556d "Add query string support for presence modifiers": `{"name":"lunr.QueryParser.parseFieldOrTerm","file":"lib/query_parser.js"}`
- **lunr.js, public names removed:** 85bdd999 "Build version 2.1.0-alpha.1": `{"name":"lunr.Builder.prototype.calculateAverageDocumentLengths","file":"lunr.js"}`
- **lunr.js, whitespace-only files:** 8e27e2b3 "Fix some lint errors": `"lib/query_parser.js"`
- **lunr.js, notes for later:** 874e79bf "Add initial implementation of term presence": `{"file":"test/search_test.js","line":585,"text":"// TODO: what is the right behaviour here?"}`
- **lunr.js, files deleted:** 4c514646 "Switch from mdown to md for markdown file ext": `"CHANGELOG.mdown"`
- **lunr.js, files deleted:** 81b4fd65 "Build version 2.1.3": `"bower.json"`
- **mnemonist, manifest fields changed:** aa777551 "Bump 0.40.8": `{"file":"package.json","field":"version","from":"0.40.7","to":"0.40.8"}`
- **mnemonist, manifest fields changed:** 4826fb2c "Bump 0.40.7": `{"file":"package.json","field":"version","from":"0.40.6","to":"0.40.7"}`
- **mnemonist, manifest fields changed:** 6b86cfbd "Bump 0.40.6": `{"file":"package.json","field":"version","from":"0.40.5","to":"0.40.6"}`
- **mnemonist, new dependencies:** f23da939 "feat: add ESM support for named exports": `{"file":"package.json","name":"obliterator","from":"^2.0.1","to":"^2.0.4"}`
- **mnemonist, new dependencies:** 39aed7a0 "Switchin to GA": `{"file":"package.json","name":"obliterator","from":"^2.0.0","to":"^2.0.1"}`
- **mnemonist, new dependencies:** 49b96b07 "Upgrading obliterator": `{"file":"package.json","name":"obliterator","from":"^1.6.1","to":"^2.0.0"}`
- **mnemonist, linter or type check silenced:** f23da939 "feat: add ESM support for named exports": `{"file":"test/exports/exports-default-test.cjs","line":1,"text":"/* eslint-disable no-empty */"}`
- **mnemonist, CI configuration changed:** f23da939 "feat: add ESM support for named exports": `{"file":".github/workflows/tests.yml","status":"M","notes":["removes 'npm run test:types'","adds '[[ \"${{ matrix.node-version }}\" != \"12.x\" ]] && npm run te`
- **mnemonist, CI configuration changed:** 899970c3 "Fixing CI?": `{"file":".github/workflows/tests.yml","status":"M","notes":[]}`
- **mnemonist, CI configuration changed:** 7b09731c "chore: Add latest node to test matrix (#189)": `{"file":".github/workflows/tests.yml","status":"M","notes":[]}`
- **mnemonist, whitespace-only files:** f23da939 "feat: add ESM support for named exports": `"fibonacci-heap.js"`
- **mnemonist, whitespace-only files:** 9119409a "Updating changelog with FixedDeque improvements by @jerome-benoit": `"fixed-deque.js"`
- **mnemonist, whitespace-only files:** 9586247c "Add missing constructors to TypeScript definitions": `"multi-map.d.ts"`
- **mnemonist, tests skipped:** cffb94c9 "Adding failing unit test to GeneralizedSuffixArray Related to #196": `{"file":"test/suffix-array.js","line":91,"text":"it.skip('should work with int values (issue #196).', function() {"}`
- **mnemonist, notes for later:** cffb94c9 "Adding failing unit test to GeneralizedSuffixArray Related to #196": `{"file":"test/suffix-array.js","line":102,"text":"// TODO: fix sentinel to be lower than anything else in the token case"}`
- **mnemonist, notes for later:** d351c922 "Adding VPTree.D": `{"file":"vp-tree.js","line":24,"text":"// TODO: is this required to implement early termination for k <= size?"}`
- **mnemonist, notes for later:** 7ceee835 "Adjusting VPTree unit tests": `{"file":"vp-tree.js","line":26,"text":"// TODO: test knn invariant sorted by distance"}`
- **mnemonist, files deleted:** 39aed7a0 "Switchin to GA": `".travis.yml"`
- **mnemonist, commented-out code:** 7ceee835 "Adjusting VPTree unit tests": `{"file":"vp-tree.js","line":133,"lines":5}`
- **mnemonist, placeholder code:** 66fb7824 "Add notes": `{"file":"vp-tree.js","line":24,"text":"// TODO: implement vantage point selection techniques (by swapping with last)"}`
- **mnemonist, placeholder code:** 39c066eb "Amending notes": `{"file":"vp-tree.js","line":24,"text":"// TODO: implement vantage point selection techniques"}`
- **mnemonist, debug output:** 32966b1a "Reversing": `{"file":"vp-tree.js","line":151,"text":"console.log('Went right with ', Array.from(indices).slice(mid, hi).map(i => {"}`
- **mnemonist, debug output:** c63a1e5b "Just need to inverse left/right": `{"file":"vp-tree.js","line":136,"text":"console.log('Vantage point', items[vantagePoint], vantagePoint);"}`
