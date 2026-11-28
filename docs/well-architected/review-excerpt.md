# Review excerpt: REL05-BP01

The full report is confidential and is not published. This is the part behind the change in this entry.

## How the review ran

| | |
| --- | --- |
| Skill | `aws-well-architected-review` (Agent Toolkit for AWS), run from Claude Code |
| Mode | Full review, November 26, 2026 |
| Coverage | 261 of 261 best practices, 57 of 57 questions |
| Documentation | Each best-practice page read through the AWS MCP server (261 of 261) |
| Read proof | Per page: content length read to the end and two verbatim quotes (checked by the agent, not by a separate tool) |
| Spot check | 10 pages read again, 10 matched (same agent, fixed sample) |
| Scope | Tracked files of the repository at commit `24820d1`. No live account inspection |

## The MCP calls

[`mcp-calls.tsv`](mcp-calls.tsv) lists every `read_documentation` call that both runs made to the AWS MCP server, extracted from the Claude Code session logs (time, run, call number, result and page).

| Run | Calls | Failed | Distinct best-practice pages read |
| --- | --- | --- | --- |
| First (`24820d1`) | 91 | 0 | 261 |
| Second (`473cd80`) | 5 | 0 | 7 |

The AWS MCP server was used to read documentation. Deployment and the tests on AWS used the AWS CLI, CDK and SDK.

## The row, as written by the review

> **REL05-BP01** Implement graceful degradation to transform applicable hard dependencies into soft dependencies
>
> - **Status:** Partially Implemented
> - **Risk level:** Medium
> - **Evidence** (observed in code): `backend/src/handler.ts:92-107` Bedrock error drops the turn, no verdicts; `useLectorDeVoz.ts:61-72` voice fallback; demo route
> - **Reason:** Impact Moderate, Likelihood Medium: voice and demo degrade well, but a Bedrock failure returns no result for the family although the rules engine could still evaluate the saved profile.
> - **Recommendation:** On model failure, save accepted profile changes and return the engine results and checklist with a fixed message, or offer a form path; test it.
> - **Expected outcome** (quoted from the AWS page): "Your components continue to serve their core function when one or more dependencies are unavailable, in a reduced but predictable manner."

## Second run, after the change

| | |
| --- | --- |
| When | November 28, 2026 |
| Mode | Scoped to question REL05 (7 best practices, 7 pages read, 2 read again) |
| Scope | A clean copy of commit `473cd80`. No live account inspection, tests not executed |
| Independence | New agent session, told not to read the first report or the project documents. Its memory index mentioned earlier work on the project; it reports not opening it |

> **REL05-BP01**
>
> - **Status:** Partially Implemented
> - **Risk level:** Medium
> - **Evidence** (observed in code): fallbacks `useLectorDeVoz.ts:61-72`, `conversar.ts:76-84`; hard deps `handler.ts:71,102-107,167-170`; demo only on one code `PantallaEntrevista.tsx:99`
> - **Reason:** Impact Moderate, Likelihood Medium: DynamoDB failure gives 500 and drops a generated answer; no circuit breaker; core function needs Bedrock for real data.
> - **Anti-pattern found:** A partial transaction failure leaves the system in an inconsistent state.
> - **Recommendation:** Return the answer if saving fails, offer demo on any server/network error, and add a no-LLM form that feeds the rules engine.

## What moved between the runs

The reason given in the first run, a Bedrock failure returning no result for the family, is no longer there. `conversar.ts:76-84`, the partial save, is now listed among the fallbacks. The status stays *Partially Implemented* for other reasons, listed above, which this entry does not address.
