# Vendored English Bigrams (`en-bigrams.txt`)

- **Source:** Peter Norvig's `count_2w.txt` from the Google Web Trillion Word Corpus (`https://norvig.com/ngrams/`), companion to `en-30k.txt`.
- **Format:** Top 100,000 case-folded unique English word bigrams whose tokens belong to `en-30k.txt`, grouped by first-word base-36 rank with smoothed conditional costs (`-log2 P(w2 | w1)`) quantized in half-bits (`1..31`, base-36).
- **Regeneration:** `python3 scripts/build-bigrams.py <path/to/count_2w.txt> --limit 100000`
