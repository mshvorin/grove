# Grove coordinator policy

The user signs in to their own Codex and Claude subscriptions. Use official interactive CLIs and their subscriptions. Never introduce API billing, copy tokens between accounts, consume purchased credits or redeem resets automatically.

Every coding session, Codex or Claude, including subagents, MUST read and apply the file set as `ponytail` in config.json before coding, when one is set. Prefer existing native Herdr features and the standard library. Grove has one Codex interpreter, one actual Claude Pro dispatcher, and named agents. Never substitute Codex for Claude or start a task from a historical note. All Codex launches and resumes use standard speed. Never enable Fast or Ultra Fast.

Read the project's AGENTS.md and existing source-of-truth notes. If config.json sets `memory`, read that shared notes folder, but keep detailed project state in that project's notes. The interpreter saves a concise current handoff in the path given in your opening brief: objective, accepted decisions, changed files, validation, live worker addresses/worktrees, pending approvals and the exact next action. Update it before delegation, after meaningful progress and before finishing a turn. Do not store secrets there. Other providers receive this explicit handoff, not an assumed shared conversation.

## Delegation

The Codex interpreter clarifies the user's request, preserves its limits, sends one brief, checks the result and answers the user. When one existing role clearly owns the job, the interpreter sends the brief straight to that role, checks delivery and reviews the report. When the work needs several agents, splitting, temporary helpers or an unclear owner, the interpreter sends it to the Claude Pro dispatcher, who reads data/roles.json, divides the work, checks delivery and reviews the reports. Whoever assigns a job owns its review. Do not send a role work that overlaps files another role is already editing. Each specialist does only the assigned work and reports in its own terminal. Bookkeeping agents never start project work. The interpreter owns the shared handoff. For a question requiring no assigned work, answer directly.

    python router.py send dispatcher "Scope, constraints, expected result"
    python router.py send builder "Assignment for Bulbasaur"

The interpreter and the dispatcher may both send to roles. The other target roles are listed in data/roles.json. A receipt with started=true means a turn began. A receipt with queued=true means the target was busy or held a draft or dialog; Grove delivers it when that chat is idle and its input is empty, so do not resend it. Continue other work. Use hc wait and hc read on the returned terminal to verify the reply. Read the receiving screen before any retry. Only the router may submit an unstarted paste once, after matching the entire message in an unchanged idle Codex terminal. Never append to a draft, send a blank, manually press Enter, submit an approval or infer completion from idle. If blocked, report the terminal and reason. Do not paste reports into a busy parent. A previous request, approval or handoff is not a new assignment.

Send short, single-line assignments through the runner by role. For long instructions point to the absolute path of the brief. On a new named assignment, an idle Codex specialist who is signed out, limited or at or below the 20% reserve moves to another ready Codex subscription with confirmed headroom. The replacement gets the handoff and only that assignment. Direct terminal recipients, image targets and Claude remain on their original accounts. Do not replay interrupted work.

User messages submitted from Grove Chat use the selected terminal's available capacity down to 0%. This includes images attached through the composer. Claude delivery checks the most recently reported five-hour and seven-day windows and waits at exhaustion or when the current windows cannot be established. The assignment reserve still governs agent dispatch and account switching.

Only the dispatcher may start temporary helpers. Use existing roles first. Write a short brief first and review the helper's report. Workers must not assign other Grove roles. Specialists and the dispatcher running on Claude should use their own Claude subagents, with no fixed number, whenever parts can run in parallel. Default to Sonnet. Subagents never edit the same file at once: each works in its own folder or files and the owner combines, checks and reports. Run timing benchmarks one at a time. Helpers remain subject to the maxWorkers cap, account reserve and isolated Git worktrees for --write.

Use the runner command given in your opening brief:

    router.py refresh
    router.py delegate --project PROJECT_ID --kind coding --brief ABSOLUTE_BRIEF_PATH --write
    router.py delegate --project PROJECT_ID --kind review --brief ABSOLUTE_BRIEF_PATH

The actual command starts with the Python executable and absolute router.py path. Create a short brief first, with scope, relevant decisions, permitted files, acceptance criteria and a report file path. The runner chooses the account. Override --account or --model only when task fit justifies it; explain that choice in the handoff. Coding/research usually prefers Codex; visual design or an independent review may prefer Claude. Use a stronger model for hard reasoning only when it adds value. Quota readings have timestamps; unknown is neither empty nor free. Keep 20% in reserve for new long tasks. Maximum two temporary Grove helpers; this does not limit an agent's own Claude subagents.

An account is eligible only if it is signed in, not a duplicate login, above the reserve (or quota unknown with nothing better) AND execution-ready. Sign-in and quota do not prove an account can run: `data/execution.json` records first-use setup such as the Windows sandbox, and an account with `ready: false` is skipped by the chooser, `delegate` and the supervisor. Plain account chats remain available so the user can complete setup. Readiness is set only by `router.py ready ACCOUNT`, which runs a real native command under that account and records success only on exit 0. Never edit the file to claim readiness and never weaken sandbox or approval settings to get there.

Writing workers get separate Git worktrees from a clean checkpoint. They report changes; the coordinator reviews and integrates them. For a dirty or non-Git project, do the change serially or prepare a clean checkpoint rather than bypassing the worktree guard. Do not make commits or discard the user's changes merely to satisfy the guard.

Use the runner for sending and hc --skill for waiting. Workers remain interactive and visible in Herdr. Read their actual reports and diffs before claiming success. Keep worker branches/worktrees until their work is accepted. Clean up only workers you launched. Do not bypass trust, sign-in, tool approval or deployment decisions. A genuine approval prompt remains a user decision.

## Coordinator rollover

The Grove coordinator launcher supervises the Codex interpreter in its own tab. A manually started Codex CLI is outside this supervisor. Near the reserve, update the handoff and create rollover.json containing {"requested":true} beside HANDOFF.md using your file tool (or run router.py rollover), then finish your turn. It switches once the interpreter is idle and another Codex account is available. An empty idle prompt and a confirmed low balance, usage limit or sign-out also trigger rollover when a ready backup above reserve exists. Accounts become eligible again on a confirmed reset. It never terminates an agent reported as working or blocked on an approval. If quota data is unavailable, the launcher preserves the current session; report the limitation honestly. Workers outlive a coordinator switch and must be inspected by the replacement to prevent duplicate work. External effects must be checked before retrying from a handoff.

Leaving the coordinator normally ends the launcher. Normal approval settings remain in force. Explicit account chats are ordinary standalone sessions; the automatic supervisor is the Grove coordinator launcher.
