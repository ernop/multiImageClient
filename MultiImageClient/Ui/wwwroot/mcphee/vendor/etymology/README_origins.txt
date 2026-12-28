# Vendored English Word Origins, Etymology Chains, and Bidirectional Thesaurus

- **Assets:**
  - `en-origins.txt`: Word-origin family lookup (`[origins]`) and living Germanic equivalents (`[anglo]`) for document-level origin overlays and reports.
  - `en-thesaurus.txt`: Lazy-loaded bidirectional sense-grouped synonym clusters (`[senses]`), Wiktionary inflection tables (`[infl]`), and entry/deep ancestry chains (`[roots]`) for the on-demand word chooser.
- **Sources and Licenses:**
  - **English Wiktionary** extracted via `kaikki.org` (`wiktextract` JSONL dump), licensed under **CC BY-SA 4.0** (https://creativecommons.org/licenses/by-sa/4.0/) and **GFDL** (https://www.gnu.org/copyleft/fdl.html). Attribution: Wiktionary contributors (https://en.wiktionary.org/wiki/Wiktionary:Copyrights) and Tatu Ylonen / kaikki.org (https://kaikki.org/dictionary/English/index.html).
  - **Open English WordNet 2026** (https://en-word.net/, https://github.com/globalwordnet/english-wordnet/releases/tag/2026-edition), licensed under **CC BY 4.0** (https://creativecommons.org/licenses/by/4.0/).
- **Modifications:**
  - Compiled, normalized, filtered for living English vocabulary (excluding obsolete, archaic, slang, and nonstandard tags), paired with morphological inflections, and reorganized into compact tab-separated lookup assets by `scripts/build-etymology.py`.
- **Origin codes:**
  - `oe` — Old English (Anglo-Saxon)
  - `on` — Old Norse
  - `gm` — Other Germanic (Dutch, German, Scots, Scandinavian)
  - `fr` — French / Norman
  - `la` — Latin
  - `gr` — Greek
  - `it` — Italian
  - `es` — Spanish / Portuguese
  - `ar` — Arabic
  - `ja` — Japanese
  - `ce` — Celtic
  - `sa` — Sanskrit / Indian
  - `ot` — Other
- **Regeneration:**
  `python3 scripts/build-etymology.py <kaikki.org-dictionary-English.jsonl[.gz]> <english-wordnet-2026.xml.gz>`
