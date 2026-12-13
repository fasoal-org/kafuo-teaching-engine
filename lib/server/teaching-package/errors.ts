/**
 * Teaching Package error vocabulary (plan §5/§6.1).
 *
 * `TeachingPackageError` carries a machine code plus the HTTP status the route
 * layer maps onto the folders-style `{ error: { code, message, details? } }`
 * envelope. `TeachingPackageStageLockedError` is the immutability guard's
 * refusal: it deliberately does NOT extend `StageAccessError`, because that
 * class is swallowed into `null` on reads (owner-bound-document-store.ts).
 */

export type TeachingPackageErrorCode =
  | 'NOT_FOUND'
  | 'INVALID_REQUEST'
  | 'ACTOR_REQUIRED'
  | 'REASON_REQUIRED'
  | 'UNSUPPORTED_LEARNING_ITEM_TYPE'
  | 'MODEL_VERSION_REQUIRED'
  | 'INVALID_TRANSITION'
  | 'STALE_STATE'
  | 'ACTIVE_SUCCESSOR_EXISTS'
  | 'APPROVAL_CONFLICT'
  | 'STAGE_CHANGED_SINCE_SUBMISSION'
  | 'GENERATION_IN_PROGRESS'
  | 'NOT_A_SUCCESSOR'
  | 'STAGE_NOT_LIVE'
  | 'STAGE_NOT_PACKAGE_ELIGIBLE'
  | 'STAGE_LOCKED'
  | 'SERVICE_UNAUTHENTICATED'
  // --- Kafuo integration (plan §4.1.6) ---
  | 'IDEMPOTENCY_CONFLICT'
  | 'FLOW_REQUIRED'
  | 'FLOW_INVALID'
  | 'CONTENT_RESOURCE_REQUIRED'
  | 'TENANT_REQUIRED'
  | 'TEACHING_MODEL_FLOW_MISMATCH'
  | 'SOURCE_VISUAL_MODEL_UNAVAILABLE'
  | 'INTEGRATION_NOT_CONFIGURED'
  | 'NORMALIZED_CONTENT_DOWNLOAD_FAILED'
  | 'NORMALIZED_CONTENT_SCHEMA_UNSUPPORTED'
  | 'NORMALIZED_CONTENT_LINEAGE_MISMATCH'
  | 'NORMALIZED_CONTENT_INTEGRITY_MISMATCH'
  | 'NORMALIZED_CONTENT_ARCHIVE_INVALID'
  | 'NORMALIZED_CONTENT_ASSOCIATION_INVALID'
  | 'NORMALIZED_CONTENT_MEDIA_INVALID'
  | 'NORMALIZED_CONTENT_EMPTY'
  /** The approved text exceeds what the outline prompt can carry; never planned from a cut. */
  | 'NORMALIZED_CONTENT_TRUNCATED'
  /** Submit refused: an essential lesson section has no teaching slide. */
  | 'ESSENTIAL_SECTION_UNCOVERED'
  /**
   * The MODEL's outline response failed Content-Unit grounding: an outline
   * omitted `sourceContentUnitIds`, returned it empty, or cited an id that
   * names nothing in the approved normalized manifest. Distinct from
   * `NORMALIZED_CONTENT_LINEAGE_MISMATCH`, which stays reserved for an actual
   * package/request lineage mismatch — a bad model answer is not a bad package.
   */
  | 'OUTLINE_CONTENT_UNIT_GROUNDING_INVALID'
  // --- Role-Specific Slide System: no silent runtime-scene → slide conversion ---
  /**
   * A runtime scene (`interactive` / `pbl`) was planned without the config its
   * family needs and the bounded outline re-roll did not fix it. The scene
   * keeps its type; it is never downgraded to a slide.
   */
  | 'OUTLINE_SCENE_CONFIG_INVALID'
  /**
   * The plan requires a scene runtime this generation cannot deliver (e.g. no
   * language model for PBL, a family disabled by configuration). A planning
   * conflict for the operator — non-retryable, never a converted slide.
   */
  | 'SCENE_RUNTIME_UNAVAILABLE'
  /**
   * An operator-configured hard limit is lower than the number of runtime
   * scenes the lesson requires. Non-retryable: raise the limit or narrow the
   * lesson scope — scenes are never trimmed or converted.
   */
  | 'SCENE_CAP_CONFLICT'
  // --- Role-Specific Slide System: visual pipeline (Wave 4) ---
  /**
   * A slide's PLANNED visual (the lesson opening's, above all) is still absent
   * after the bounded native-elements regeneration. A typed quality failure —
   * never downgraded to a log line, never a bare opening.
   */
  | 'ORIENTATION_VISUAL_MISSING'
  /**
   * A governed package carries a learner-visible image without an `approved`
   * visual-compliance verdict (rejected, or unresolved — fail closed). Blocks
   * submit / approve with the offending scene + element list.
   */
  | 'VISUAL_COMPLIANCE_UNAPPROVED'
  // --- Kafuo question-flow closure (B1) ---
  | 'TEACHING_PACKAGE_NOT_APPROVED'
  | 'QUESTION_SOURCE_CONTEXT_UNAVAILABLE'
  | 'OBJECTIVE_NOT_IN_PACKAGE'
  | 'OBJECTIVE_TEACHING_MISSING'
  | 'QUESTION_GENERATION_MODEL_UNAVAILABLE'
  | 'QUESTION_GENERATION_OUTPUT_INVALID'
  // --- Kafuo student lesson entry: approved introduction read ---
  /** The approved version's Teaching Model has no introduction projection; fail closed. */
  | 'INTRODUCTION_FLOW_UNSUPPORTED'
  /** The approved Stage lacks the orientation scenes/text the projection needs. */
  | 'INTRODUCTION_INCOMPLETE'
  // --- Kafuo learner quiz grading (server-side; the client never holds keys) ---
  /** The scene id is not a quiz scene of the pinned version's Stage. */
  | 'QUIZ_SCENE_NOT_FOUND'
  /** The submission names question ids the stored quiz scene does not contain. */
  | 'QUIZ_QUESTION_NOT_IN_SCENE'
  /**
   * GTP DG5-WP4: the id is not an in-slide activity a learner may be graded on (absent, or
   * in a scene that may be held behind an attempt boundary).
   */
  | 'ACTIVITY_NOT_FOUND'
  // --- Teaching Skills canonical versioning (Module 2 W1, plan §M) ---
  /**
   * A historical exact canonical Skill version cannot be resolved for
   * interpretation: the skill is unknown to the registry, the version was
   * never declared, its retained snapshot is absent, or its bytes drifted
   * from the declared content digest. Reported, never substituted with a
   * newer version (FR-TS-036, VAL-TS-019).
   */
  | 'SKILL_LINEAGE_UNRESOLVABLE'
  // --- Teaching Skills policy parsing + resolution (Module 2 W5, plan §J/§M) ---
  /** A governed request's flow item carries no Skill Policy — fail closed (BR-TS-048). */
  | 'SKILL_POLICY_REQUIRED'
  /** A received Skill Policy is malformed or internally incoherent (FR-TS-011, VAL-TS-003). */
  | 'SKILL_POLICY_INVALID'
  /** A referenced canonical Skill identity does not exist in TE's registry (VAL-TS-001). */
  | 'SKILL_NOT_FOUND'
  /** A referenced exact canonical Skill version does not resolve (VAL-TS-002, AC-TS-010). */
  | 'SKILL_VERSION_UNRESOLVED'
  // --- Teaching Skills generation-time selection (Module 2 W10, plan §J) ---
  /**
   * A selected Skill assignment is invalid for its flow position: the ref is
   * outside the position's permitted set (VAL-TS-004 — the unrestricted catalog
   * is never a fallback, BR-TS-048), or otherwise structurally invalid.
   */
  | 'SKILL_ASSIGNMENT_INVALID'
  /**
   * A required Skill rule was not satisfied according to its explicit policy
   * scope and role (VAL-TS-005 — no default scope is ever inferred, BR-TS-010).
   */
  | 'SKILL_REQUIREMENT_UNSATISFIED'
  // --- Teaching Skills deterministic validators (Module 2 W12, plan §J/§K) ---
  /**
   * Authoritative flow instructions and configured Skill Policy cannot be
   * satisfied together (FR-TS-074): a Teaching Model CONFIGURATION fault, never
   * an agent or reviewer fault — a reviewer cannot override it, and the remedy
   * is a new Teaching Model version (BR-TS-051).
   */
  | 'TEACHING_MODEL_CONFIG_CONTRADICTORY'
  /**
   * A Scene's instructional/non-instructional classification is structurally
   * invalid on a governed package: absent, or outside the closed vocabulary
   * (VAL-TS-007 — never derived from Skill absence, BR-TS-054).
   */
  | 'SCENE_CLASSIFICATION_INVALID'
  // --- Teaching Skills submit gate (Module 2 W17, plan §J/§K/§L) ---
  /**
   * Alignment at Submit is unresolved (VAL-TS-010, AC-TS-032/034): a governed
   * Scene is stale against its baseline (a material edit, Skill change or
   * classification change after the last baseline), or has never been
   * validated or confirmed at all. Uncertainty is never silently resolved as
   * success — the reviewer confirms, corrects, or regenerates (FR-TS-044/071).
   */
  | 'SKILL_ALIGNMENT_UNRESOLVED'
  | 'SLIDES_NEED_REGENERATION'
  // --- Warnings a person accepts (owner, 28 Nov 2026: the code does not have the last word) ---
  /**
   * Submit or Approve carries a warning nobody accepted: a problem a check found and
   * could not fix, which a person may waive («سيبها كده») with a reason instead of fix.
   * `details` is `{ gate, warnings }`, one entry per warning not covered by a valid
   * acceptance: its code, scope (the slides or units and the digest of their content),
   * message key, fix actions, who may accept it and whether a reason is mandatory.
   * Never raised for a refusal that is not converted to a warning, and never off g5.v12.
   */
  | 'WARNING_ACCEPTANCE_REQUIRED'
  // --- Teaching Actions + Action Engine (Module 3/4 W1, plan §7.1.2) ---
  /**
   * A governed run could not resolve a Scene's authoritative Flow context:
   * no `teachingStage` on the outline, an out-of-range `flowIndex`, a stage/key
   * mismatch, or empty Flow Instructions. An unresolvable authoritative
   * context is a bad request, not a bad model answer — non-retryable
   * (TAE-RQ-009/012; details are identity-only per plan §12.6).
   */
  | 'GOVERNED_FLOW_CONTEXT_UNRESOLVED'
  // --- Teaching Actions + Action Engine (Module 3/4 W2, plan §7.2) ---
  /**
   * A governed Scene's content generation failed after bounded retries
   * (TAE-RQ-017): the Flow position cannot be silently dropped, so the run
   * refuses rather than binding a Stage with a missing Scene — and the
   * failure carries its own code, never a TEACHING_MODEL_FLOW_MISMATCH.
   * Retryable at the attempt level: a bad model answer is not a bad package.
   */
  | 'GOVERNED_SCENE_GENERATION_FAILED'
  /**
   * A governed Scene's Action generation fell back to the model-free
   * defaults on every bounded attempt (TAE-RQ-017): structurally canonical
   * but pedagogically ungoverned output may never be bound as the package's
   * Stage. Retryable at the attempt level, same precedent.
   */
  | 'GOVERNED_ACTION_GENERATION_FAILED'
  // --- Teaching Actions + Action Engine (Module 3/4 W3, plan §7.3/§9) ---
  /** A canonical Action violates its variant's required-field structure (TAE-RQ-004/022). */
  | 'ACTION_STRUCTURE_INVALID'
  /**
   * A governed Scene carries an Action of a type outside the canonical union
   * (TAE-RQ-034): the refusal names it verbatim and requires removal or
   * explicit replacement — never an inferred candidate (TAE-RQ-032).
   */
  | 'ACTION_TYPE_UNKNOWN'
  /** A deterministic reference (element / media / agent) resolves against nothing persisted (TAE-RQ-023). */
  | 'ACTION_REFERENCE_INVALID'
  /**
   * A scene's spoken narration still breaks the server's spoken-language
   * register policy (e.g. formal Arabic where Saudi speech is required, or
   * foreign script) after its bounded scene-level re-rolls. Deliberately NOT
   * retryable at the attempt level: the retries belong to the scene, never to
   * the whole package.
   */
  | 'SPEECH_REGISTER_NONCOMPLIANT'
  // --- Kafuo R1 subject routing (contracts §1/§3.4/§6, plan §7.1) ---
  /**
   * The subject code is not in the code-owned policy table, or one of its two
   * targets cannot be resolved against the registry. Non-retryable: an
   * unrouted subject never falls back to a generic model (ROUTE-01).
   */
  | 'SUBJECT_ROUTE_UNAVAILABLE'
  /** Both routes of the subject pair failed for one teaching call (retryable). */
  | 'TEACHING_MODEL_UNAVAILABLE'
  /** The ledger's started row could not be written, so no model call was made (retryable). */
  | 'ACCOUNTING_UNAVAILABLE'
  /** A conversational request exceeded the target counter's effective cap at the executor (retryable). */
  | 'BUDGET_ASSERTION_FAILED'
  // --- Kafuo R1 student / learner grants (contracts §5, plan §9.3) ---
  /** The bearer/cookie grant is missing, malformed, mis-signed, or of the wrong kind. */
  | 'GRANT_INVALID'
  /** The grant was valid but its `exp` has passed: the client must re-bootstrap. */
  | 'GRANT_EXPIRED'
  /** The per-grant turn token bucket is empty (`TUTOR_TURNS_PER_MINUTE`). */
  | 'RATE_LIMITED'
  // --- Kafuo R1 conversational runtime (contracts §3.4, §5; plan §6.4, P6) ---
  /** The requested subject is not in the student grant's allowed list. */
  | 'SUBJECT_NOT_ALLOWED'
  /** The conversation's pinned subject is no longer in the current grant (send only). */
  | 'SUBJECT_NO_LONGER_AVAILABLE'
  /** Ownership mismatch or unknown id: a non-enumerating 404. */
  | 'CONVERSATION_NOT_FOUND'
  // --- D-05 Free Chat answer rating: Kafuo → TE signed ownership check ---
  /**
   * The message is not a Free Chat tutor answer in a conversation of this
   * tenant + student (unknown id, a student message, another owner, a Help
   * message id): one non-enumerating 404 for every case.
   */
  | 'ANSWER_NOT_FOUND'
  /** A Kafuo-signed request with a missing or wrong signature, or a missing or wrong `purpose`. */
  | 'SIGNATURE_INVALID'
  /** A Kafuo-signed request whose timestamp is not digits or is more than 300 s off. */
  | 'SIGNATURE_STALE'
  /** The same logical turn is still generating (younger than the route deadline). */
  | 'TURN_IN_PROGRESS'
  /** A legacy help-turn replay carried a different `requestDigest` for the same `turnId`. */
  | 'TURN_DIGEST_CONFLICT'
  /** Kafuo refused the meter reservation (`{ window, resetAt, reason }` in details). */
  | 'ALLOWANCE_EXHAUSTED'
  /**
   * Kafuo refused the meter reservation because the student's account is
   * inactive, suspended or deleted (`reason: account_inactive`, SR-36). Not retryable.
   */
  | 'ACCOUNT_INACTIVE'
  /** Kafuo could not be reached for the reservation: no model call was made (retryable). */
  | 'METER_UNAVAILABLE'
  /**
   * ET-16 (c), G2: Kafuo's learner access check refused this learner grant's
   * learning item (Premium ended, a hold, a lost acquisition…; `details.reason`).
   * The Stage document / signed media is not served. Not retryable unchanged.
   */
  | 'LEARNER_ACCESS_REVOKED'
  /**
   * ET-16 (c), G2: the learner access check could not be completed (Kafuo
   * unreachable, a 5xx, a misconfigured entitlement mode). Fails closed (retryable).
   */
  | 'LEARNER_ACCESS_UNAVAILABLE'
  /**
   * ET-16 (a), G2: the durable handoff-nonce store could not record the redeem,
   * so no grant is minted (fails closed, retryable).
   */
  | 'HANDOFF_STORE_UNAVAILABLE'
  /** Rules + academic block + the student message alone exceed the input budget. */
  | 'REQUEST_TOO_LARGE'
  /** Legacy help-turn grounding units exceed the 10,000-char ceiling. */
  | 'GROUNDING_TOO_LARGE'
  /** The experiment safety guard replaced the reply with the boundary message. */
  | 'SAFETY_BOUNDARY'
  /** Help: Scene Content Unit authority cannot be established (P7). */
  | 'HELP_GROUNDING_UNAVAILABLE'
  /** Help: the question is outside the current Scene (P7). */
  | 'OUTSIDE_SCENE_SCOPE'
  /** The client disconnected before the turn completed. */
  | 'ABORTED'
  // --- Reviewer-driven single-slide regeneration (single-slide-regeneration-plan §14) ---
  /** A `read` Editor grant asked for a mutation. */
  | 'READ_ONLY_GRANT'
  /** The named Scene is not part of the grant's Stage. */
  | 'SCENE_NOT_FOUND'
  /** Only `slide` Scenes are regenerable by a reviewer (quiz / interactive / PBL are not). */
  | 'SCENE_TYPE_NOT_REGENERABLE'
  /** W6: a bank quiz Scene shows Kafuo question-bank questions; it has nothing to regenerate. */
  | 'BANK_QUIZ_NOT_REGENERABLE'
  /** W6: Kafuo could not be reached (or could not grade) for a bank quiz; retryable. */
  | 'BANK_QUIZ_UNAVAILABLE'
  // Kafuo Agent API D2a: this process holds too many page images; retry later.
  | 'AGENT_REVIEW_BUSY'
  // Kafuo Agent API D2a: the request body is over the agent review cap.
  | 'AGENT_REVIEW_BODY_TOO_LARGE'
  /** W6: Kafuo refused a bank quiz read or grade (a definitive 4xx). */
  | 'BANK_QUIZ_REFUSED'
  /** The slide plans a textbook visual, but none of its selected ids resolves in the manifest. */
  | 'SOURCE_VISUAL_UNRESOLVED'
  /** Slide content generation produced nothing usable. */
  | 'SCENE_CONTENT_GENERATION_FAILED'
  /** Action generation fell back to model-free defaults on a package regeneration. */
  | 'SCENE_ACTION_GENERATION_FAILED'
  /** Another regeneration of the same Scene holds a valid lease. */
  | 'SCENE_REGENERATION_IN_PROGRESS'
  /** The Scene was written by someone else between the start and the commit. */
  | 'SCENE_CHANGED_DURING_REGENERATION'
  /** The regeneration's lease was reclaimed before its commit. */
  | 'REGENERATION_LEASE_LOST'
  /** The stored document is on an older DSL version; no whole-document fallback is taken. */
  | 'DOCUMENT_NOT_CURRENT'
  /** The provider answered but the commit could not be recorded; retry with a new key. */
  | 'REGENERATION_PERSISTENCE_FAILED'
  /** The regeneration id is unknown for this Stage. */
  | 'REGENERATION_NOT_FOUND'
  /** Restore: the regeneration is not a succeeded one, or was already restored. */
  | 'REGENERATION_NOT_RESTORABLE'
  /** Restore: the Scene changed after the regeneration wrote it. */
  | 'SCENE_CHANGED_SINCE_REGENERATION'
  /** A grant-delegated Scene write carried no revision precondition. */
  | 'PRECONDITION_REQUIRED'
  /** A grant-delegated Scene write was based on a revision that is no longer current. */
  | 'SCENE_REVISION_CONFLICT'
  // --- Reviewer-generated slide for a lesson part (reviewer-generated-slide plan §16) ---
  /** No flow, a legacy successor, or no retained lesson parts (`details.reason`). */
  | 'INSERTION_NOT_SUPPORTED'
  /** Unknown, non-instructional, textless, duplicate, or more than 3 units. */
  | 'INSERTION_UNIT_INVALID'
  /** A chosen unit is already cited by a live slide. */
  | 'INSERTION_UNIT_ALREADY_COVERED'
  /** The anchors are not adjacent, or no teaching stage is allowed there. */
  | 'INSERTION_POSITION_NOT_ALLOWED'
  /** The anchors or the stage changed before the commit. */
  | 'INSERTION_POSITION_CHANGED'
  /** The projected or final document fails the exact Teaching Model Flow. */
  | 'INSERTION_FLOW_INVALID'
  /** The new slide adds a scene-policy diagnostic. */
  | 'INSERTION_FLOW_POLICY_VIOLATION'
  /** The planner's answer failed validation after one corrective re-ask. */
  | 'INSERTION_PLAN_INVALID'
  /** A governed slide's alignment baseline could not be stamped. */
  | 'INSERTION_ALIGNMENT_UNAVAILABLE'
  /** Whole-stage Skill validation fails on existing scenes or the flow (`details.offendingSceneIds`). */
  | 'INSERTION_SKILLS_INVALID'
  /** The candidate shows an image outside the eligible approved set. */
  | 'INSERTION_VISUAL_NOT_APPROVED'
  /** Three build attempts found no stable stage revision. */
  | 'INSERTION_STAGE_BUSY'
  /** The insertion's lease expired or its token changed. */
  | 'INSERTION_LEASE_LOST'
  /** The request reached T1 after its admission deadline: no run under its key can start any more. */
  | 'INSERTION_ADMISSION_CLOSED'
  /** A status lookup outside tenant + version + Stage. */
  | 'INSERTION_NOT_FOUND'
  /** The slide was generated but could not be recorded; nothing was written. */
  | 'INSERTION_PERSISTENCE_FAILED'
  /** Another insertion runs on the Stage. */
  | 'SCENE_INSERTION_IN_PROGRESS'
  /** A regeneration runs (for an insertion), or an insertion runs (for a regeneration, B-3). */
  | 'STAGE_GENERATION_IN_PROGRESS'
  /** The idempotency key was already used for a different insertion request. */
  | 'IDEMPOTENCY_KEY_REUSED'
  // --- Reviewer audio repair of one Scene (scene-narration-audio-regeneration-plan) ---
  /** The Stage's TTS route (or any server TTS provider) is not available now. */
  | 'NARRATION_AUDIO_UNAVAILABLE'
  /** No spoken line could be synthesized; nothing was written. */
  | 'NARRATION_AUDIO_GENERATION_FAILED'
  // --- Superadmin-configured narration route (tts-provider-routing-admin-config-plan §3.2) ---
  /**
   * `narration.ttsRoute` names an unknown provider or catalogue voice, or a
   * voice whose language differs from `learningItem.language`. Refused before
   * any attempt exists; never replaced by another voice.
   */
  | 'TTS_ROUTE_INVALID'
  /**
   * The configured route's provider has no server key or is disabled. Refused
   * before any attempt exists, so no silent lesson is built (D-7).
   */
  | 'TTS_ROUTE_UNAVAILABLE'
  // --- Superadmin-configured generation model route (teaching-generation-model-admin-config-plan-2026-11-18 D-11) ---
  /**
   * `modelRoute` names a model outside the TE catalogue, a thinking value that
   * model does not offer, the same model twice, or a malformed `settingKey`.
   * Refused before any attempt exists; never replaced by another model.
   */
  | 'GENERATION_ROUTE_INVALID'
  /**
   * A configured route's model has no server key (or is not registered) on this
   * Teaching Engine. Refused before any attempt exists; no other model is used.
   */
  | 'GENERATION_ROUTE_UNAVAILABLE'
  /**
   * `routePin: "original"` (plan D-18) cannot be honoured: the version's
   * producing attempt records no subject route, its code table is no longer
   * today's, its frozen route can no longer run here, or subject routing is
   * off. Refused before any attempt exists; never replaced by today's route.
   */
  | 'ORIGINAL_ROUTE_UNAVAILABLE'
  // --- Quran and hadith (quran-text-handling-rules-plan Q-5, Q-14) ---
  /**
   * A regenerated or inserted Scene changed, invented, cut, explained or spoke
   * a Quran verse or hadith; nothing was written.
   */
  | 'SACRED_TEXT_ALTERED'
  /**
   * The source carries a Quran quote the backend's canonical check flagged
   * (`canonical_status: "mismatch"`); generation is refused until review.
   */
  | 'SACRED_TEXT_CANONICAL_MISMATCH'
  // --- Admin-correction pause / resume (slide-classification-admin-correction-plan §3) ---
  /** The attempt is not paused for correction (or its checkpoint is not awaiting). */
  | 'CORRECTION_NOT_AWAITING'
  /** A resume was asked while admin-correctable issues remain on the candidate. */
  | 'CORRECTION_INCOMPLETE'
  /** The re-sent request is not the attempt's request (canonical digest differs). */
  | 'CORRECTION_REQUEST_MISMATCH'
  /** The re-acquired source is not the source the candidate was planned from. */
  | 'CORRECTION_SOURCE_DRIFT'
  /** An administrator abandoned the paused attempt (terminal, retryable by a new attempt). */
  | 'ADMIN_CORRECTION_ABANDONED'
  /**
   * Kafuo Agent API E2: the agent's correction routes refuse an operation the agent is
   * never offered (`review_plan`, `revert_fix`) or an actor that is not `agent:<id>`.
   */
  | 'AGENT_ACTION_NOT_ALLOWED'
  // --- Kafuo Release 1 game deferral (kafuo-game-deferral.ts) ---
  /**
   * A Kafuo request, outline or Scene would generate a learning game, which
   * Kafuo Release 1 defers. Non-retryable: the remedy is the game-free Teaching
   * Model version (or abandoning an attempt started before the deferral).
   */
  | 'GAME_GENERATION_DEFERRED'
  // --- Regenerate only the flagged slides (owner, 15 Nov 2026) ---
  /** The version's current Stage has no finished AI review to take the open findings from. */
  | 'PACKAGE_REVIEW_NOT_READY'
  /** The version's AI review (or a flagged-slide regeneration) is still queued or running. */
  | 'PACKAGE_REVIEW_IN_PROGRESS'
  /**
   * A-34: the finished AI review is of another revision of the Stage (edited since, or a
   * row from before A-34): no verdict on what is submitted or approved. Regenerate flagged
   * asks one fresh review that only reviews.
   */
  | 'PACKAGE_REVIEW_STALE'
  /**
   * GTP Fix Plan V1.1 D2: the fresh `package-review-v16` verdict keeps an open AP1 (a
   * question the lesson opens and never answers) or AP4 (a joke or analogy that changes
   * the meaning): a teaching-intent loss blocks Submit and Approve.
   */
  | 'PACKAGE_REVIEW_INTENT_OPEN'
  /** No open finding sits on a slide a regeneration may fix (only teacher-only issues remain). */
  | 'NO_REGENERABLE_SLIDES'
  // --- Kafuo Agent API E3: delete a duplicate slide (delete-duplicate-scene.ts) ---
  /** The slide is not a duplicate of the kept one (type, bank quiz, or a part only it teaches). */
  | 'SCENE_NOT_DUPLICATE'
  /** Deleting the slide would leave a covered lesson part with no slide. */
  | 'PART_WOULD_BE_UNTAUGHT'
  /** D-6: a real part link needs a successful dry run by the same key first (30 min). */
  | 'LINK_DRY_RUN_REQUIRED'
  /** An agent op of this idempotency key is still running (narration audio synthesis). */
  | 'AGENT_OP_IN_PROGRESS'
  // --- Kafuo Agent API phase 2 wave F2: direct package edits (agent-edit-ops.ts) ---
  /** A bank quiz shows Kafuo's approved questions; TE holds none to edit. */
  | 'BANK_QUIZ_NOT_EDITABLE'
  /** SCI-02: submit/approve refused while active scientific issue reports remain unverified/inconclusive. */
  | 'UNVERIFIED_SCIENTIFIC_ISSUE_REPORTS'
  /** D-8: an engine-written question (`q_guide_…`) is rebuilt from the guide on every regeneration. */
  | 'ENGINE_QUESTION_NOT_EDITABLE'
  /** The quiz item shows a Quran verse or hadith (the exercise rule): left to a person. */
  | 'SACRED_EXERCISE_ITEM'
  /** A correct option that is not among the item's options. */
  | 'QUIZ_KEY_NOT_IN_OPTIONS'
  /** A single-choice item needs exactly one correct option. */
  | 'QUIZ_SINGLE_KEY_COUNT'
  /** The quiz's only item cannot be deleted. */
  | 'QUIZ_LAST_ITEM'
  /** A short answer graded by a teacher or the model (no key today) is not keyed by the agent. */
  | 'QUIZ_ITEM_NOT_KEYED'
  /** No quiz item, option, narration line or element with that id on the slide. */
  | 'QUIZ_ITEM_NOT_FOUND'
  | 'QUIZ_OPTION_NOT_FOUND'
  | 'NARRATION_LINE_NOT_FOUND'
  | 'ELEMENT_NOT_FOUND'
  /** The op does not apply to this kind of scene or element. */
  | 'SCENE_TYPE_NOT_EDITABLE'
  | 'ELEMENT_NOT_TEXT'
  /** The edit changes a Quran verse or hadith the package pins (the editor's own guard). */
  | 'SACRED_TEXT_PINNED'
  /** A new narration line states a guide answer before the learner's try. */
  | 'GUIDE_ANSWER_LEAK'
  /** A8: the slide was not made stale by this tenant's agent alone. */
  | 'STALE_NOT_BY_AGENT'
  // --- Kafuo Agent API phase 2 F3.3: add a textbook image (add-slide-image.ts) ---
  /** Not an eligible source visual of the slide's lesson parts (or unreadable for the planner). */
  | 'VISUAL_NOT_ELIGIBLE'
  /** The textbook image is already on the slide's canvas. */
  | 'VISUAL_ALREADY_ON_SLIDE'
  /** The slide shows images the fresh re-plan cannot carry; adding would delete them (H2). */
  | 'SLIDE_IMAGES_NOT_CARRIED'
  /** The slide already shows the most images an added image allows (H2). */
  | 'SLIDE_IMAGE_LIMIT'
  /** The regenerated slide lost an image it already showed; nothing was written (H2). */
  | 'VISUAL_NOT_KEPT';

const CODE_STATUSES: Record<TeachingPackageErrorCode, number> = {
  CORRECTION_NOT_AWAITING: 409,
  CORRECTION_INCOMPLETE: 409,
  CORRECTION_REQUEST_MISMATCH: 409,
  CORRECTION_SOURCE_DRIFT: 409,
  ADMIN_CORRECTION_ABANDONED: 409,
  AGENT_ACTION_NOT_ALLOWED: 422,
  GAME_GENERATION_DEFERRED: 422,
  PACKAGE_REVIEW_NOT_READY: 409,
  PACKAGE_REVIEW_IN_PROGRESS: 409,
  PACKAGE_REVIEW_STALE: 409,
  PACKAGE_REVIEW_INTENT_OPEN: 409,
  NO_REGENERABLE_SLIDES: 409,
  SCENE_NOT_DUPLICATE: 422,
  PART_WOULD_BE_UNTAUGHT: 422,
  LINK_DRY_RUN_REQUIRED: 409,
  AGENT_OP_IN_PROGRESS: 409,
  BANK_QUIZ_NOT_EDITABLE: 422,
  ENGINE_QUESTION_NOT_EDITABLE: 422,
  SACRED_EXERCISE_ITEM: 422,
  QUIZ_KEY_NOT_IN_OPTIONS: 422,
  QUIZ_SINGLE_KEY_COUNT: 422,
  QUIZ_LAST_ITEM: 422,
  QUIZ_ITEM_NOT_KEYED: 422,
  QUIZ_ITEM_NOT_FOUND: 404,
  QUIZ_OPTION_NOT_FOUND: 422,
  NARRATION_LINE_NOT_FOUND: 404,
  ELEMENT_NOT_FOUND: 404,
  SCENE_TYPE_NOT_EDITABLE: 422,
  ELEMENT_NOT_TEXT: 422,
  SACRED_TEXT_PINNED: 422,
  GUIDE_ANSWER_LEAK: 422,
  STALE_NOT_BY_AGENT: 422,
  VISUAL_NOT_ELIGIBLE: 422,
  VISUAL_ALREADY_ON_SLIDE: 409,
  SLIDE_IMAGES_NOT_CARRIED: 422,
  SLIDE_IMAGE_LIMIT: 422,
  VISUAL_NOT_KEPT: 502,
  NOT_FOUND: 404,
  INVALID_REQUEST: 400,
  ACTOR_REQUIRED: 400,
  REASON_REQUIRED: 400,
  UNSUPPORTED_LEARNING_ITEM_TYPE: 400,
  MODEL_VERSION_REQUIRED: 400,
  INVALID_TRANSITION: 409,
  STALE_STATE: 409,
  ACTIVE_SUCCESSOR_EXISTS: 409,
  APPROVAL_CONFLICT: 409,
  STAGE_CHANGED_SINCE_SUBMISSION: 409,
  GENERATION_IN_PROGRESS: 409,
  NOT_A_SUCCESSOR: 409,
  STAGE_NOT_LIVE: 422,
  STAGE_NOT_PACKAGE_ELIGIBLE: 422,
  STAGE_LOCKED: 423,
  SERVICE_UNAUTHENTICATED: 401,
  IDEMPOTENCY_CONFLICT: 409,
  FLOW_REQUIRED: 400,
  FLOW_INVALID: 400,
  CONTENT_RESOURCE_REQUIRED: 400,
  TENANT_REQUIRED: 400,
  TEACHING_MODEL_FLOW_MISMATCH: 409,
  SOURCE_VISUAL_MODEL_UNAVAILABLE: 422,
  INTEGRATION_NOT_CONFIGURED: 503,
  NORMALIZED_CONTENT_DOWNLOAD_FAILED: 502,
  NORMALIZED_CONTENT_SCHEMA_UNSUPPORTED: 422,
  NORMALIZED_CONTENT_LINEAGE_MISMATCH: 409,
  NORMALIZED_CONTENT_INTEGRITY_MISMATCH: 422,
  NORMALIZED_CONTENT_ARCHIVE_INVALID: 422,
  NORMALIZED_CONTENT_ASSOCIATION_INVALID: 422,
  NORMALIZED_CONTENT_MEDIA_INVALID: 422,
  NORMALIZED_CONTENT_EMPTY: 422,
  NORMALIZED_CONTENT_TRUNCATED: 422,
  ESSENTIAL_SECTION_UNCOVERED: 422,
  OUTLINE_CONTENT_UNIT_GROUNDING_INVALID: 422,
  OUTLINE_SCENE_CONFIG_INVALID: 422,
  SCENE_RUNTIME_UNAVAILABLE: 409,
  SCENE_CAP_CONFLICT: 409,
  ORIENTATION_VISUAL_MISSING: 422,
  VISUAL_COMPLIANCE_UNAPPROVED: 422,
  TEACHING_PACKAGE_NOT_APPROVED: 409,
  QUESTION_SOURCE_CONTEXT_UNAVAILABLE: 409,
  OBJECTIVE_NOT_IN_PACKAGE: 422,
  OBJECTIVE_TEACHING_MISSING: 422,
  INTRODUCTION_FLOW_UNSUPPORTED: 422,
  INTRODUCTION_INCOMPLETE: 422,
  QUIZ_SCENE_NOT_FOUND: 404,
  QUIZ_QUESTION_NOT_IN_SCENE: 422,
  ACTIVITY_NOT_FOUND: 404,
  QUESTION_GENERATION_MODEL_UNAVAILABLE: 503,
  QUESTION_GENERATION_OUTPUT_INVALID: 502,
  SKILL_LINEAGE_UNRESOLVABLE: 409,
  SKILL_POLICY_REQUIRED: 400,
  SKILL_POLICY_INVALID: 422,
  SKILL_NOT_FOUND: 422,
  SKILL_VERSION_UNRESOLVED: 422,
  SKILL_ASSIGNMENT_INVALID: 422,
  SKILL_REQUIREMENT_UNSATISFIED: 422,
  TEACHING_MODEL_CONFIG_CONTRADICTORY: 422,
  SCENE_CLASSIFICATION_INVALID: 422,
  SKILL_ALIGNMENT_UNRESOLVED: 409,
  SLIDES_NEED_REGENERATION: 409,
  WARNING_ACCEPTANCE_REQUIRED: 409,
  GOVERNED_FLOW_CONTEXT_UNRESOLVED: 422,
  GOVERNED_SCENE_GENERATION_FAILED: 422,
  GOVERNED_ACTION_GENERATION_FAILED: 422,
  ACTION_STRUCTURE_INVALID: 422,
  ACTION_TYPE_UNKNOWN: 422,
  ACTION_REFERENCE_INVALID: 422,
  SPEECH_REGISTER_NONCOMPLIANT: 422,
  SUBJECT_ROUTE_UNAVAILABLE: 422,
  TEACHING_MODEL_UNAVAILABLE: 503,
  ACCOUNTING_UNAVAILABLE: 503,
  BUDGET_ASSERTION_FAILED: 503,
  GRANT_INVALID: 401,
  GRANT_EXPIRED: 401,
  RATE_LIMITED: 429,
  SUBJECT_NOT_ALLOWED: 403,
  SUBJECT_NO_LONGER_AVAILABLE: 403,
  CONVERSATION_NOT_FOUND: 404,
  ANSWER_NOT_FOUND: 404,
  SIGNATURE_INVALID: 401,
  SIGNATURE_STALE: 400,
  TURN_IN_PROGRESS: 409,
  TURN_DIGEST_CONFLICT: 409,
  ALLOWANCE_EXHAUSTED: 429,
  ACCOUNT_INACTIVE: 403,
  METER_UNAVAILABLE: 503,
  LEARNER_ACCESS_REVOKED: 403,
  LEARNER_ACCESS_UNAVAILABLE: 503,
  HANDOFF_STORE_UNAVAILABLE: 503,
  REQUEST_TOO_LARGE: 422,
  GROUNDING_TOO_LARGE: 422,
  SAFETY_BOUNDARY: 200,
  HELP_GROUNDING_UNAVAILABLE: 422,
  OUTSIDE_SCENE_SCOPE: 422,
  ABORTED: 499,
  READ_ONLY_GRANT: 403,
  SCENE_NOT_FOUND: 404,
  SCENE_TYPE_NOT_REGENERABLE: 422,
  BANK_QUIZ_NOT_REGENERABLE: 422,
  BANK_QUIZ_UNAVAILABLE: 503,
  AGENT_REVIEW_BUSY: 503,
  AGENT_REVIEW_BODY_TOO_LARGE: 413,
  BANK_QUIZ_REFUSED: 502,
  SOURCE_VISUAL_UNRESOLVED: 422,
  SCENE_CONTENT_GENERATION_FAILED: 502,
  SCENE_ACTION_GENERATION_FAILED: 422,
  SCENE_REGENERATION_IN_PROGRESS: 409,
  SCENE_CHANGED_DURING_REGENERATION: 409,
  REGENERATION_LEASE_LOST: 409,
  DOCUMENT_NOT_CURRENT: 409,
  REGENERATION_PERSISTENCE_FAILED: 503,
  REGENERATION_NOT_FOUND: 404,
  REGENERATION_NOT_RESTORABLE: 409,
  SCENE_CHANGED_SINCE_REGENERATION: 409,
  PRECONDITION_REQUIRED: 428,
  SCENE_REVISION_CONFLICT: 409,
  INSERTION_NOT_SUPPORTED: 422,
  INSERTION_UNIT_INVALID: 422,
  INSERTION_UNIT_ALREADY_COVERED: 409,
  INSERTION_POSITION_NOT_ALLOWED: 422,
  INSERTION_POSITION_CHANGED: 409,
  INSERTION_FLOW_INVALID: 422,
  INSERTION_FLOW_POLICY_VIOLATION: 422,
  INSERTION_PLAN_INVALID: 502,
  INSERTION_ALIGNMENT_UNAVAILABLE: 422,
  INSERTION_SKILLS_INVALID: 422,
  INSERTION_VISUAL_NOT_APPROVED: 422,
  INSERTION_STAGE_BUSY: 409,
  INSERTION_LEASE_LOST: 409,
  INSERTION_ADMISSION_CLOSED: 409,
  INSERTION_NOT_FOUND: 404,
  INSERTION_PERSISTENCE_FAILED: 503,
  SCENE_INSERTION_IN_PROGRESS: 409,
  STAGE_GENERATION_IN_PROGRESS: 409,
  IDEMPOTENCY_KEY_REUSED: 409,
  NARRATION_AUDIO_UNAVAILABLE: 503,
  NARRATION_AUDIO_GENERATION_FAILED: 502,
  TTS_ROUTE_INVALID: 400,
  TTS_ROUTE_UNAVAILABLE: 409,
  GENERATION_ROUTE_INVALID: 400,
  GENERATION_ROUTE_UNAVAILABLE: 409,
  ORIGINAL_ROUTE_UNAVAILABLE: 409,
  SACRED_TEXT_ALTERED: 502,
  SACRED_TEXT_CANONICAL_MISMATCH: 422,
  UNVERIFIED_SCIENTIFIC_ISSUE_REPORTS: 409,
};

export class TeachingPackageError extends Error {
  readonly code: TeachingPackageErrorCode;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: TeachingPackageErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'TeachingPackageError';
    this.code = code;
    this.status = CODE_STATUSES[code];
    this.details = details;
  }
}

/**
 * The stage guard's refusal. `reason` is the protecting status
 * (`in_review`/`approved`/`superseded`/`discarded`), `displaced`, or
 * `package-owned` (delete refusal). The message begins with the fixed prefix so
 * route error mapping can rely on it.
 */
export class TeachingPackageStageLockedError extends Error {
  readonly stageId: string;
  readonly reason: string;

  constructor(stageId: string, reason: string) {
    super(`teaching package stage locked (${reason}) for ${JSON.stringify(stageId)}`);
    this.name = 'TeachingPackageStageLockedError';
    this.stageId = stageId;
    this.reason = reason;
  }
}

/**
 * Realm-safe detection. The app answers requests from more than one module
 * graph (Next dev HMR, the instrumentation bundle), where `instanceof` is false
 * across copies while the error's declared name is exactly right — and a lock
 * refusal that degrades to 500 is the one a client retries forever.
 */
export function isTeachingPackageStageLockedError(
  error: unknown,
): error is TeachingPackageStageLockedError {
  return (
    error instanceof TeachingPackageStageLockedError ||
    (typeof error === 'object' &&
      error !== null &&
      (error as { name?: unknown }).name === 'TeachingPackageStageLockedError')
  );
}

/**
 * True when the error is a PostgreSQL unique violation (23505) — the backstop
 * behind every partial unique index. Same three-line check as
 * `lib/server/folder-name-errors.ts` (which keeps its copy private).
 */
export function isPgUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '23505'
  );
}
