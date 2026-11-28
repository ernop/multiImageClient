# Vendored English Word Origins & Living Germanic Equivalents (`en-origins.txt`)

- **Sources:**
  - Word origins extracted from English Wiktionary via `kaikki.org` (`wiktextract` JSONL dump), licensed under CC BY-SA 4.0 / GFDL.
  - Living Germanic synonym candidates mined from Open English WordNet 2025 (`https://en-word.net/`), licensed under CC BY 4.0, filtered through Wiktextract origins and `en-30k.txt`, supplemented with verified living Old English / Old Norse plain-English pairs.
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
- **Regeneration:** `python3 scripts/build-etymology.py <kaikki-English.jsonl> <english-wordnet-2025.xml.gz>`
