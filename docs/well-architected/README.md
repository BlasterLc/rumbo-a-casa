# When the AI fails, what was already recorded stays

Entry for **Let the Agent Review You** (AWS Builder Center, November 25–30, 2026).

Rumbo a Casa helps Chilean families find out which state housing subsidies they can apply for. It already existed before this hackathon. It was built by a two-person team; **this entry is my own work and covers only the five commits of November 26 described below.**

[See the whole change, line by line](https://github.com/BlasterLc/rumbo-a-casa/compare/wa-review-before...wa-review-after) · [Live app](https://d26duk07atmc3z.cloudfront.net)

| Before | After |
| --- | --- |
| <img src="images/before-result.png" alt="Before: the result screen still shows 3 programs after the savings correction was lost" width="320" /> | <img src="images/after-result.png" alt="After: the result screen shows 4 programs because the correction was saved" width="320" /> |
| The family corrects their savings, the model fails mid-answer, and the correction is lost: **3 programs**. | Same script: the correction is saved and the result shows **4 programs**. |

## The review

I ran the `aws-well-architected-review` skill from Agent Toolkit for AWS with Claude Code, on November 26, as a full review (261 best practices), reading the AWS documentation through the AWS MCP server. The prompt asked for it by name:

> Use the Well-Architected Review skill of Agent Toolkit to run a full review of this project.

## The recommendation I implemented

**[REL05-BP01](https://docs.aws.amazon.com/wellarchitected/latest/framework/rel05-bp01.html), graceful degradation**, rated *partially implemented, medium risk*. The review recommended:

> On model failure, save accepted profile changes and return the engine results and checklist with a fixed message, or offer a form path; test it.

The expected outcome in the AWS page is that components "continue to serve their core function when one or more dependencies are unavailable, in a reduced but predictable manner."

**Why this one:** the family feels it. A person tells the assistant something that changes what they can apply for, the model fails, and that detail is gone. It could also be measured before and after with the same script.

[Review excerpt](review-excerpt.md): the full row and how the review ran.

## What changed

**Backend.** The chat turn is a loop: the model calls a tool that updates the family profile, then writes its answer. If a later model call failed, the whole turn was discarded and the API answered `503`. Now:

- If the turn already recorded new details, they are saved, the rules engine evaluates them, and the API answers `200` with a fixed message that says the answer was cut off.
- If nothing new was recorded, it still answers `503`, as before.
- The failure is logged.

**Web app: found while reproducing the failure.** The review had not flagged this; it counted demo mode as a good fallback. Demo mode, offered right after an error, replaced the family's data with a fictional family, and leaving it wiped the profile, results, documents and file number. The demo now lives apart and never writes over the family's session.

| Commit | Change |
| --- | --- |
| `c216533` | Keep what was understood when the model fails mid-turn |
| `f9d83d0` | Demo mode lives apart from the family's session |
| `bb8a157` | Leaving the demo returns to the family's conversation |
| `7bd4e7a` | Discard a saved demo that lacks the document list |
| `473cd80` | A session left in demo mode recovers its identifier and messages |

## Evidence

### 1. The new tests fail on the old code

Run the tests from the new version against the old source (Node 24):

```bash
git clone https://github.com/BlasterLc/rumbo-a-casa.git && cd rumbo-a-casa
git checkout wa-review-before
git checkout wa-review-after -- ':(glob)**/*.test.ts' ':(glob)**/*.test.tsx'
npm ci && npm test

git checkout -f wa-review-after
npm test
```

| | Passing | Failing |
| --- | --- | --- |
| Old code, new tests | 709 | **22** (6 for the chat turn, 16 for demo mode) |
| New code | 731 | 0 |

### 2. The same script, before and after

[`measure.mts`](measure.mts) drives the real handler, rules engine and web app on a local copy, with a **simulated model and database**, and triggers the failure on purpose.

```bash
git checkout main
npm ci
npx playwright install chromium
cp docs/well-architected/measure.mts /tmp/measure.mts

git checkout wa-review-before          # then repeat with wa-review-after
(cd web && npm run dev -- --port 5198 --strictPort)    # leave running in another terminal
mkdir -p /tmp/out && node --import ./node_modules/tsx/dist/loader.mjs /tmp/measure.mts "$PWD" /tmp/out http://localhost:5198
```

The script prints its measures in Spanish (`MEDIDA`):

| Measure | Before | After |
| --- | --- | --- |
| Detail from the failed turn kept | 0 of 1 | 1 of 1 |
| Profile, results, documents and file number intact after leaving demo mode | 0 of 4 | 4 of 4 |

Only the first row comes from the review's recommendation; the second is the demo mode problem I found while reproducing it.

### 3. The same failure against real Amazon Bedrock and DynamoDB

[`real-aws.mts`](real-aws.mts) runs the real handler and rules engine from a local copy, calling the same Claude Haiku 4.5 profile as production and writing to a **temporary DynamoDB table**. Right after the model records the savings correction, the next call is sent to a model that does not exist, so Bedrock itself returns the error (`ValidationException`). What was stored is read back with a consistent read. Three runs per version:

| Measure | Before | After |
| --- | --- | --- |
| Correction stored in DynamoDB | [0 of 3](real-aws-before.txt) | [3 of 3](real-aws-after.txt) |
| Answer `200` with results | 0 of 3 | 3 of 3 |
| Programs the stored profile qualifies for | 3 | 4 |
| Control, first call fails: `503` and nothing changed | 3 of 3 | 3 of 3 |

```bash
git checkout main
npm ci
export AWS_REGION=us-east-1            # and your credentials, with access to the model
aws dynamodb create-table --table-name rumbo-evidence-temp --billing-mode PAY_PER_REQUEST \
  --attribute-definitions AttributeName=sessionId,AttributeType=S --key-schema AttributeName=sessionId,KeyType=HASH
cp docs/well-architected/real-aws.mts /tmp/real-aws.mts

git checkout wa-review-before          # then repeat with wa-review-after
node --import ./node_modules/tsx/dist/loader.mjs /tmp/real-aws.mts "$PWD" rumbo-evidence-temp 3

aws dynamodb delete-table --table-name rumbo-evidence-temp
```

The script pauses between turns (`PAUSA_MS`, 25 s by default) to stay within a low Bedrock request quota.

### 4. A real mid-turn failure on the deployed Lambda

The after run changed nothing that was deployed. The account allows 10 requests per minute for the model, and a chat turn needs two or three. [`prod/prod-test.mts`](prod/prod-test.mts) spends that quota with one-token calls and then sends the savings correction through the live app, in a browser. Bedrock itself throttles a later call of the same turn, after the model has recorded the correction.

| Case, on the deployed Lambda | Before (`24820d1`) | After |
| --- | --- | --- |
| Throttled mid-turn: correction kept | 0 of 4 (`503`, still 12 UF) | 3 of 3 (`200`, 120 UF, 4 programs) |
| Throttled on the first call (control) | — | `503`, still 12 UF (1 run) |
| Demo mode opened from the error, then left: data intact | — | Session, profile, results, documents and file number |
| Correction with no failure | — | `200`, 4 programs |

For the before, I redeployed commit `24820d1` for about 16 minutes, ran the same throttle and restored the current version, checking that the Lambda code hash and the web bundle matched the starting ones. The old code answers `503` whichever call fails, so each attempt was confirmed from Bedrock's own metrics: the turn consumed model tokens (4,663 to 9,356 input tokens per attempt, against 88 in a control where no turn call got through) and the Lambda ran for 1.1 to 2.2 seconds.

Before: [raw output](prod-before/salida.txt), [metrics per attempt](prod-before/results.json), [CloudWatch](prod-before/logs-cloudwatch.txt), [chat](prod-before/chat.png), [result](prod-before/result.png), [script](prod-before/prod-before.mts).

CloudWatch ([`prod/logs-cloudwatch.txt`](prod/logs-cloudwatch.txt)); the code logs in Spanish, and the second message means "Bedrock failed mid-turn; saving what was understood":

```
2026-11-28T05:08:52Z  Bedrock falló ThrottlingException: Too many requests, please wait before trying again.  [ThrottlingException]
2026-11-28T05:11:33Z  Bedrock falló a mitad del turno; se guarda lo entendido ThrottlingException: Too many requests, please wait before trying again.  [ThrottlingException]
2026-11-28T05:14:12Z  Bedrock falló a mitad del turno; se guarda lo entendido ThrottlingException: Too many requests, please wait before trying again.  [ThrottlingException]
2026-11-28T05:31:30Z  Bedrock falló a mitad del turno; se guarda lo entendido ThrottlingException: Too many requests, please wait before trying again.  [ThrottlingException]
```

Raw output: [`prod/salida.txt`](prod/salida.txt) and [`prod/results.json`](prod/results.json). Screens: [cut-off answer](prod/5-falla-real-1-chat.png), [result](prod/5-falla-real-1-resultado.png), [error](prod/6-control-chat.png), [demo](prod/3-demo.png). The test sessions were fictional and were deleted afterwards.

Run it only against your own stack: it exhausts the model's request quota for about a minute at a time.

## Deployed

The new version was deployed to AWS (Amazon CloudFront, AWS Lambda, Amazon Bedrock, Amazon DynamoDB) on November 27. After deploying, the published web app matched the local build and a live chat turn saved the details sent.

## Limits

- On the deployed Lambda the failure was provoked by exhausting the request quota, so the error is a throttle. Demo mode was checked there only on the new version. The timeout case is covered by a test, not reproduced on AWS.
- Only details the assistant had already recorded are kept. If the first model call fails, nothing new is saved.
- The recommendation's alternative, a form path when the model is down, was not built.
- The same review finding also covers timeouts and an off switch. They are not part of this change.
