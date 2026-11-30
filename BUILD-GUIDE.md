# Build guide: Collections Prioritization Copilot

How this pack is put together, how its numbers are defined, and how to adapt it to your own servicing data with Cortex Code (CoCo). To install and run it, see the [README](README.md). The synthetic data and its planted stories are described in [data/README.md](data/README.md).

## Outcome and users

Collections teams have more delinquent accounts than hours in the day. They need to reach the accounts most likely to roll to 60+ days past due (DPD) first, on the channel and at the time each borrower actually answers, with an offer that fits, and without breaking contact limits or conduct rules.

| User | Screen | Decision they make in the app |
|---|---|---|
| Collector | Today's queue, Account view | Which account to work next, on which channel and time, with which offer, and what to say |
| Collections manager | Portfolio, Ask | Where delinquency is rolling, whether promises are being kept, and which segments need a different strategy |
| QA and compliance reviewer | Call QA | Which calls need coaching or escalation, and which agents to review |

## Architecture

```mermaid
flowchart LR
  subgraph src [Source data]
    gen[Seeded generator in sql/setup.sql]
  end
  subgraph sf [Snowflake: COLLECTIONS_COPILOT]
    gen --> raw[RAW tables: accounts, delinquency, payments, contacts, promises, hardship, transcripts]
    raw --> snaps[ML.SNAPSHOTS view]
    snaps --> feat[ML.ACCOUNT_FEATURES dynamic table]
    raw --> prof[ML.CONTACT_PROFILE dynamic table]
    feat --> train[ML.TRAIN_MODEL procedure]
    train --> model[ML.ROLL_RISK_XGB in Model Registry]
    model --> score[ML.SCORE_ACCOUNTS and ML.SCORES]
    score --> queue[APP.TODAY_QUEUE dynamic table]
    prof --> queue
    raw --> qa[APP.TRANSCRIPT_QA: rule plus AI_CLASSIFY and AI_COMPLETE]
    queue --> views[APP views: PORTFOLIO_DAILY, ACCOUNT_STATUS, PROMISES]
    views --> sv[APP.COLLECTIONS_SV semantic view]
    sv --> agent[APP.COLLECTIONS_AGENT]
  end
  subgraph appLayer [App]
    client[lib/client.ts] --> mock[Sample: lib/mock/sample.json]
    client --> live[Live: app/api and lib/live-data.ts via snowflake-sdk]
  end
  live --> queue
  live --> views
  live --> qa
  live --> model
  live --> agent
```

| Snowflake capability | Where it's used |
|---|---|
| Snowflake SQL, seeded `RAW.U` function | Generates every table, so each run creates the same rows |
| Dynamic tables | `ACCOUNT_FEATURES`, `CONTACT_PROFILE`, and `TODAY_QUEUE`, each `TARGET_LAG = '1 day'` |
| Snowpark Python procedures, task | `TRAIN_MODEL` trains XGBoost; `SCORE_ACCOUNTS` batch scores; `SCORE_ACCOUNTS_TASK` is created suspended |
| Model Registry | `ROLL_RISK_XGB` version `V1`; the account view re-scores one account live with `PREDICT_PROBA` |
| `AI_CLASSIFY` (multi-label) | Reviews agent conduct on every transcript |
| `AI_COMPLETE` | Coaching notes for flagged calls, conversation guides, and on-demand re-reviews |
| Semantic view and Cortex Agent | Plain-English questions on accounts and promises to pay |

**One role, least privilege.** The app connects as `COLLECTIONS_COPILOT_ROLE` with secondary roles off. Inputs are bind variables, and queue filters come from a fixed list, never user text. Row-level access by team or region isn't modeled; every collector sees every account.

**Roll-risk model.** Training rows are snapshots of past delinquency episodes at 10, 20, 30, and 45 DPD, for episodes starting 2026-07-18 to 2026-09-14, labeled 1 if the account later reached 60+ DPD. The 13 features in `ACCOUNT_FEATURES` are point in time (delinquency, credit, promise, contact, and payment history). A quarter of accounts is held out to measure AUC.

**Contact propensity is not a model.** `CONTACT_PROFILE` is the smoothed reach rate per account, channel, and time band, `(reached + 0.3) / (attempts + 3)`, so a few attempts don't look like certainty. The queue picks the best cell as the plan and the most-used cell as the usual attempt.

**Contact limit and offers.** If the best channel is a call and the account already has 7 calls in 7 days (`RAW.CONFIG.CALL_LIMIT_7D`), the plan switches to SMS (with consent) or email. The suggested offer is the first match in a fixed order, from disaster forbearance down to a promise to pay. `lib/rules.ts` checks every collector action the same way in both modes. All of these rules are illustrative.

**Call QA.** A phrase rule checks for the required disclosure, because `AI_CLASSIFY` was unreliable at spotting an absence. `AI_CLASSIFY` then reviews conduct against four risk labels. The planted-issue column is never shown to the model.

## KPIs

| KPI | Definition | Formula | Source | Screen | On the synthetic data |
|---|---|---|---|---|---|
| 30+ DPD rate | Share of loans 30 or more days past due on the business date | `COUNT_IF(DPD >= 30) / COUNT(*) × 100` | `APP.ACCOUNT_STATUS`, `APP.PORTFOLIO_DAILY` | Portfolio | — |
| Roll rate | Share of accounts at 1 to 59 DPD on Oct 16 that moved to a worse bucket or left the book by Nov 15 | `COUNT_IF(b.DPD IS NULL OR bucket(b) > bucket(a)) / COUNT(*)` | `RAW.DELINQUENCY_DAILY` | Portfolio | — |
| Cure rate | Share of accounts at 1 to 89 DPD on Oct 16 that were current on Nov 15 | `COUNT_IF(b.DPD = 0) / COUNT(*)` | `RAW.DELINQUENCY_DAILY` | Portfolio | — |
| Promise-kept rate | Share of resolved promises that were kept | `COUNT_IF(STATUS = 'KEPT') / COUNT_IF(STATUS IN ('KEPT', 'BROKEN'))` | `APP.COLLECTIONS_SV` (`PROMISES`) | Portfolio, Ask | — (story 2 is the related signal: 97% of training snapshots with 2+ broken promises reached 60+ DPD, against 59% with none) |
| Roll risk | Model probability that an account at 1 to 59 DPD rolls to 60+ DPD | `ROLL_RISK_XGB!PREDICT_PROBA`, positive class | `ML.SCORES`, `APP.TODAY_QUEUE` | Today's queue, Account view | `L018004`: 95% (story 2) |
| Expected recovery | Past due weighted by the chance of reaching the borrower on the best channel and time | `PAST_DUE × BEST_REACH_RATE` | `APP.TODAY_QUEUE` | Today's queue | — |
| Priority score | Ranks the queue | `PAST_DUE × BEST_REACH_RATE × ROLL_RISK`, ranked descending | `APP.TODAY_QUEUE` | Today's queue | 245 accounts with an evening-text plan but a usual morning call (story 1) |
| Disaster eligible | Accounts in a declared ZIP whose delinquency began no earlier than 30 days before the declaration | `dd.ZIP IS NOT NULL AND delinq_start >= DECLARED_ON − 30 days` | `APP.TODAY_QUEUE` | Today's queue, Account view | 199 eligible, none enrolled (story 3) |
| Flagged calls | Transcripts with at least one QA flag | `COUNT_IF(ARRAY_SIZE(FLAGS) > 0)` | `APP.TRANSCRIPT_QA` | Call QA | `TR900001` flagged high risk; every planted issue flagged, no clean call flagged (story 4) |

Dashes mean the value isn't a planted story; read it in the app. Sample and Live counts match because Sample mode was captured from a Live run; AI text can differ slightly between runs.

## Build it with CoCo

Open the cloned repository in Cortex Code and work through these phases. Each ends with a check.

1. **Understand the pack.** "Walk me through this repo: the tables and dynamic tables in `sql/setup.sql`, how the roll-risk model is trained and scored, how `TODAY_QUEUE` ranks accounts, and how the app reads data in Sample and Live mode."
   Done when you can explain the priority score and where each of its three inputs comes from.
2. **Deploy it as-is.** Follow the README's Live mode steps, then: "Show me the top 10 rows of `APP.TODAY_QUEUE` and check them against the planted stories in data/README.md."
   Done when the queue, the disaster cluster, and `TR900001` match data/README.md.
3. **Map your data.** "Using the Map your data table in BUILD-GUIDE.md, map my servicing tables to the pack's `RAW` tables as views. Don't change any source objects. List the columns that hold PII."
   Done when the views return rows with the pack's column names and `ACCOUNT_FEATURES` refreshes on them.
4. **Adapt the KPIs and screens.** "Replace the illustrative contact limit and offer rules with ours, retrain `ROLL_RISK_XGB` on my history, and show me the AUC, feature importance, and how the top of the queue changes."
   Done when the KPI table above matches your definitions and the model is reviewed.
5. **Tighten governance.** "Add a row access policy so collectors see only their team's accounts, mask borrower names and last four digits for QA reviewers, and test each role."
   Done when each role sees only what your collections policy allows.
6. **Validate.** Run the checks below before anyone relies on it.

## Map your data

| Pack table.column | Meaning | Your source | Notes |
|---|---|---|---|
| `ACCOUNTS.ACCOUNT_ID`, `PRODUCT`, `ZIP` | Loan, product, and borrower location | | ZIP drives disaster eligibility |
| `ACCOUNTS.CREDIT_SCORE`, `PRINCIPAL_BALANCE`, `PRIOR_DELINQ_12M` | Credit features | | Model inputs |
| `ACCOUNTS.SMS_CONSENT`, `PREFERRED_LANGUAGE` | Contact preferences | | SMS is planned only with consent |
| `DELINQUENCY_DAILY.AS_OF_DATE`, `DPD`, `PAST_DUE` | Daily delinquency snapshot | | Drives buckets, roll, cure, and the model label |
| `PAYMENTS.PAID_ON` | Payments received | | Days since payment |
| `CONTACT_ATTEMPTS.ATTEMPT_TS`, `CHANNEL`, `TIME_BAND`, `OUTCOME` | Every call, text, and email | | Reach rate, calls in 7 days |
| `PROMISES_TO_PAY.DUE_DATE`, `PROMISE_AMOUNT`, `STATUS` | Promises and whether they were kept | | `KEPT`, `BROKEN`, or `PENDING` |
| `HARDSHIP_ENROLLMENTS.PROGRAM_ID`, `ENROLLED_ON` | Past hardship enrollments | | Blocks a repeat deferral within a year |
| `DISASTER_DECLARATIONS.ZIP`, `DECLARED_ON` | Declared disaster areas | | Disaster forbearance eligibility |
| `CALL_TRANSCRIPTS.TRANSCRIPT_ID`, `ACCOUNT_ID`, `AGENT_NAME`, `TRANSCRIPT` | Call text | | Goes through Cortex AI |
| `CONFIG.AS_OF_DATE`, `CALL_LIMIT_7D` | Business date and contact limit | | Replace the illustrative limit |

## Validate

- **Reconcile.** Compare the 30+ DPD rate, roll and cure rates, and promise-kept rate with your servicing system's month-end report for the same date. Investigate any difference over a few percent before going further.
- **Check the guardrails.** Try to schedule a call past the contact limit, an SMS without consent, and a hardship offer the account isn't eligible for. Each should be refused in both Sample and Live mode.
- **Review the model and QA.** Check AUC, feature importance, and fairness across segments before using roll risk. Score a labeled set of your calls and measure precision and recall per QA label; flags are for human review, not a legal finding.
- **Review the limitations.** Read the README's Known limitations and decide which ones matter for your rollout.
