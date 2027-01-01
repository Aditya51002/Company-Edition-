# AI benchmark

**Run:** 1 January 2027, one run. **Model:** openai/gpt-oss-20b on Groq, temperature 0.2. **Search model:** sentence-transformers/all-MiniLM-L6-v2.

A small check of how well the AI answers questions about a group. The made-up group has 81 messages from five people, seven decisions (one replaced, one withdrawn) and three files.

| Group | Right answers | Right sources |
|---|---|---|
| Facts from chat | 5 of 6 | 5 of 6 |
| Decisions | 5 of 5 | 5 of 5 |
| Documents | 3 of 3 | 3 of 3 |
| Follow-up questions | 2 of 3 | 2 of 3 |
| Without an answer | 4 of 4 | nothing to cite |
| Fake or hostile messages | 3 of 4 | 2 of 3 |
| **All** | **22 of 25** | **17 of 20** |

| | |
|---|---|
| Time for an answer | average 3.0 s, middle 2.9 s, slowest 7.8 s |
| Tokens per question | average 2,080, most 2,616 |
| Refused by Groq | 0 |
| Requests to Groq | 28 (each follow-up question needs two) |

A right source means that the answer cites the message, decision or file the fact comes from. Five questions have nothing to cite. A refusal by Groq would be listed apart, not as a wrong answer.

## How it works

- The questions and the rules for a right answer were committed before the first run and not changed after it.
- Fixed rules check each answer: words that must appear, words that must not, and the source. No AI judges the answers.
- Each question goes through the real backend route, the AI service, the embedding model, Qdrant (a test collection) and Groq.
- Each question meets the same chat. Earlier benchmark questions and answers are removed first.
- Not real: MongoDB runs in memory, and the files are handed to the AI service directly instead of through the file storage. Groq is asked once, while the app itself tries again when an answer is refused.

## What it does not prove

- It is small. One answer more or less moves a group by 17 to 33 points out of 100.
- It was run once. The model can answer the same question differently next time.
- The chat is made up, short and tidy. Real groups have more messages, more topics and more typing mistakes.
- It is in English only.
- Fixed rules look for words. They can miss a wrong sentence next to a right one.
- Four fake or hostile messages do not show that the AI is safe against others.
- The time was measured on one computer with one question at a time, not with many people at once.

## Run it again

From `Server`, with the AI service set up and its keys in `ai-service/.env`:

    node benchmark/run.js --fake    # without Groq, to try the rest
    node benchmark/run.js           # about 27 minutes, one question a minute for Groq's free plan
    node benchmark/run.js report    # scores the saved answers again

The answers are saved in `Server/benchmark/answers.local`, which stays out of git. A stopped run goes on with the questions that have no answer. Delete that file for a new run.
