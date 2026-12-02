# Gemini 4 Carbon

match: gemini-4-carbon, carbon
tier: strong
checked: 2026-11-21
recheck: 2026-12-21

## Use for
- The hardest long-horizon work: plans and designs across many files, and deep reasoning. The vendor places it there, and it leads Neon on a hard reasoning test. [official](https://blog.google/innovation-and-ai/models-and-research/gemini-models/introducing-gemini-4-neon/)
- Work that needs a very long context held at once. [independent](https://www.datastudios.org/post/gemini-4-neon-vs-gemini-4-carbon-comparison)
- Reviewing another family's build, with proof demanded for every finding (see below).
- Not routine builds or repair rounds. It writes at about half Neon's speed, took 37 minutes a task against 15 in independent runs, and costs more per task. [independent](https://www.valyu.ai/blogs/gemini-4-neon-vs-carbon-vs-hydrogen-vs-argon)

## Settings
- Levels: low, medium (default), high. There is no xhigh.
- High for plans and reviews. Medium for everything else.
- Set a time limit on every launch. The vendor's model card warns of slowness and timeouts. [official](https://deepmind.google/models/model-cards/gemini-4-carbon/)
- Do not set temperature, top_p or top_k.

## Order wording
- Be direct. Context first, request last. One delimiter style.
- Ask for one bounded output: one plan, or one review of one change.
- State every requirement as a check under "Done means". It missed a stated requirement in one test. [anecdote](https://www.glbgpt.com/hub/gemini-carbon-review/)

## Worker lines
- Write your result to the handback file as you go, so a timeout still leaves usable work.
- Every claim about the code names the file and line and quotes the text. Do not state what you have not opened.
- Change only the files in the only-touch list.
- Run every "Done means" command and paste the real output, including failures.

## Failure modes and fixes
- States false things about the code in analysis and review: one reviewer measured 18% false claims. Fix: a finding needs file, line, quoted text and a reproduction; drop any without. [anecdote](https://finance.biggo.com/news/925ac84778d1bb07)
- Long runs that end with no output (one 45-minute review loop reported). Fix: the time limit, one bounded output, results written as it goes. [anecdote](https://nokiapoweruser.com/google-deepmind-releases-gemini-4-carbon-wins-glitches/)
- Slow and costly for ordinary work. Fix: send builds and repairs to a faster model and keep Carbon for the plan and the review.

## As reviewer
- Useful on another family's build when each finding carries a reproduction. Do not act on a finding it cannot reproduce. See `review-gemini`.
