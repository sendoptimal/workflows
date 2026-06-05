 PRD: Workflow Builder
 Wishup Internal Operations Platform

 Version                          1.0

 Status                           Draft

 Author                           Product

 Date                             May 2026

 Scope                            Internal Ops — CSMs, Account Managers, Operations Team




   1. Problem Statement
 Customer communications at Wishup are currently hardcoded at the backend. Any change to the content, timing, or logic
 of an outgoing communication — a CSAT survey, a payment reminder, a feedback request — requires a backend
 deployment. This creates three compounding problems.

 Errors that reach customers. Because communications cannot be reviewed before they go out, issues like blank email
 bodies, duplicate reminders sent within hours of each other, and CSAT surveys triggered for churned accounts have all
 occurred in production. These errors damage customer trust and create unnecessary support escalations.

 No ownership at the team level. CSMs and account managers are the people closest to the customer relationship.
 They know which accounts need a softer reminder, which clients respond better to a personal email versus a templated
 one, and which NPS scores warrant an immediate follow-up. None of this context can be applied today because the
 communication logic is not in their hands.

 Inconsistency across the customer lifecycle. Without a central, configurable system, different team members manage
 outreach differently — some manually, some through half-built automations, some not at all. The result is inconsistent
 customer experience and no reliable data on what was sent, when, and to whom.

 The solution is not to fix individual communications one by one. It is to give the operations team a tool to own, configure,
 and manage all customer communications themselves — without writing code.




   2. Proposed Solution
 A no-code Workflow Builder built into Wishup's internal operations platform. It allows any team member with access to
 configure automated, multi-step communication workflows using a visual, node-based interface.

 Each workflow is built by connecting a set of nodes — units of work — that cover the full lifecycle of a customer
 communication: what triggers it, what data gets fetched, which customers qualify, what gets sent, how long to wait, and
 what to do next based on what happened.

 The builder ships with nine node types in V1. These nodes are sufficient to build CSAT surveys, payment reminders,
 feedback collection flows, and any custom customer outreach — without any backend involvement.

 Every workflow can be tested before going live. Team members can configure test data at the builder level and preview
 the output of each node individually before the workflow runs on real customers.

 Two primary workflow patterns are supported at launch:

 Pattern 1 — Outreach Workflow




Wishup Internal — Confidential                                                                                           Page 1
 Initiates a communication to customers based on a time schedule, a system event, or a data condition. Handles the send,
 the delay, and the follow-up if there is no response.

 Pattern 2 — Response Capture Workflow

 Triggered when a customer submits a survey or form. Fetches the relevant customer record, determines whether a
 feedback entry already exists, and either creates a new one or updates the existing record with the new response.




   3. User Stories
 As a CSM, I want to configure a CSAT survey workflow that automatically sends to my clients 30 days after their VA start
 date, so I do not have to track and send these manually.

 As an account manager, I want to set up a payment reminder workflow that sends a personalised email 3 days before a
 due date and a follow-up if there is no payment after 2 days, so overdue accounts are handled consistently without me
 chasing them.

 As an operations lead, I want to be able to edit the content of any outgoing customer communication myself without
 raising a backend ticket, so errors can be fixed immediately.

 As a CSM, I want to preview what an email will look like for a specific customer before the workflow goes live, so I can
 catch errors before they reach the customer.

 As an ops team member, I want the system to automatically log feedback ratings against the right organisation record
 when a CSAT response comes in, so the data is always up to date without manual entry.

 As a team lead, I want to know that as we grow, these same workflows can be extended to our customers directly, so we
 are not rebuilding the tool from scratch later.




   4. Workflow Builder — Core Concepts

 Workflow
 A named, ordered sequence of nodes with a defined trigger. Has two states — Draft (being configured) and Active
 (running on live data). Each workflow belongs to one team member and has a defined scope (which customer segment it
 applies to).


 Node
 A single unit of work within a workflow. Each node has a type, a set of configurable fields, and a defined output. Nodes
 are connected sequentially. Only one path through the workflow executes per run, determined by Decision Node
 conditions.


 Variable
 A named container for a piece of data, created by one node and usable by any downstream node. Referenced using
 {{variable_name}} syntax inside any text field, prompt, subject line, or email body. Variables are the primary
 mechanism by which nodes share information with each other.


 Branch
 A named execution path created by a Decision Node. Only the branch whose conditions are met is followed. All nodes on
 unmatched branches are skipped.


 Test Mode




Wishup Internal — Confidential                                                                                         Page 2
 A builder-level configuration that allows team members to run the workflow against dummy data before activating it. Test
 data is entered once at the top of the builder and flows through every node. Each node shows a preview of its output
 when in test mode.




   5. Node Specifications


 Node 1 — Trigger
 What it does

 Defines the event or condition that starts the workflow. Every workflow begins with exactly one Trigger node. Nothing
 runs until the trigger fires.

 Three trigger types are available. The user selects one per workflow.



 Type A — Time Based
 Fires the workflow on a recurring schedule or at a specific date and time.


 Field                                     Type                                       Description

 Trigger Name                              Text                                       Label for this trigger (e.g. "Monthly
                                                                                      CSAT Send")

 Schedule Type                             Select                                     Run once / Repeat

 Frequency                                 Select                                     Daily / Weekly / Monthly / Custom
                                                                                      interval

 Time                                      Time picker                                What time of day to run

 Timezone                                  Select                                     Defaults to account timezone

 Start Date                                Date picker                                When the schedule becomes active

 End Date                                  Date picker                                Optional — when to stop running

 Filter Customers By                       Conditions builder                         Which customer records this workflow
                                                                                      should run against on each scheduled
                                                                                      execution (e.g. Subscription Status =
                                                                                      Active, VA Start Date = 30 days ago)

 Output Variables (auto-created)


 Variable                                                       Description

 `{{trigger_time}}`                                             Timestamp when the trigger fired

 `{{trigger_type}}`                                             TIME_BASED

 `{{customer_email}}`                                           Email of the customer this run is for

 `{{customer_name}}`                                            Name of the customer

 `{{org_name}}`                                                 Organisation name




 Type B — Event Based
 Fires when a specific event occurs in a connected system.




Wishup Internal — Confidential                                                                                                Page 3
 Field                                     Type                                       Description

 Trigger Name                              Text                                       Label for this trigger

 Event Source                              Select                                     Wishup Internal System / Pipedrive /
                                                                                      Google Forms / Gmail

 Event Type                                Select (depends on source)                 For Internal: Record Created, Record
                                                                                      Updated, Status Changed, Form
                                                                                      Response Received. For Pipedrive:
                                                                                      Deal Stage Changed, Contact Added.
                                                                                      For Gmail: Email Received.

 Event Filter                              Conditions builder                         Additional conditions to narrow which
                                                                                      events fire the trigger (e.g. only fire
                                                                                      when Form Response = CSAT Survey
                                                                                      AND Rating is not empty)

 Output Variables (auto-created)


 Variable                                                       Description

 `{{trigger_time}}`                                             Timestamp of the event

 `{{trigger_type}}`                                             EVENT_BASED

 `{{event_source}}`                                             Which system the event came from

 `{{event_payload}}`                                            Raw event data (accessible as sub-variables e.g.
                                                                `{{event_payload.email}}`)




 Type C — Condition Based
 Fires when a record in the system meets a defined condition for the first time.


 Field                                     Type                                       Description

 Trigger Name                              Text                                       Label for this trigger

 Record Type                               Select                                     Customer / Organisation / Subscription /
                                                                                      VA

 Check Frequency                           Select                                     How often to evaluate the condition —
                                                                                      Hourly / Daily / Real-time

 Conditions                                Conditions builder                         One or more field conditions that must
                                                                                      be true for the trigger to fire (e.g.
                                                                                      Payment Due Date = Today,
                                                                                      Subscription Status = Active)

 Fire Once Per Record                      Toggle                                     ON by default — prevents the same
                                                                                      record from triggering the workflow more
                                                                                      than once per cycle

 Output Variables (auto-created)


 Variable                                                       Description

 `{{trigger_time}}`                                             Timestamp of evaluation

 `{{trigger_type}}`                                             CONDITION_BASED

 `{{record_id}}`                                                ID of the record that met the condition

 `{{record_type}}`                                              Type of the record

 `{{customer_email}}`                                           Email from the matched record



Wishup Internal — Confidential                                                                                            Page 4
 Node 2 — Decision Node
 What it does

 Evaluates one or more conditions against any variable in the current workflow and routes execution down the first
 matching branch. Used to personalise the workflow path based on customer data, API responses, survey scores, or AI
 outputs.

 Can be placed anywhere in the workflow. Multiple Decision Nodes can exist in one workflow.

 Configuration Fields


 Field                                   Type                                       Description

 Node Name                               Text                                       Label for this node (e.g. "Check
                                                                                    Payment Status", "Route by NPS
                                                                                    Score")

 Branches                                Editable list                              One or more named branches, each
                                                                                    with its own condition set

 Default Branch                          Select                                     Branch to follow if no conditions match

 Branch Configuration

 Each branch is configured with:


 Field                                   Type                                       Description

 Branch Name                             Text                                       Clear label for this path (e.g. "Paid",
                                                                                    "Overdue", "High Score")

 Conditions                              Editable list                              One or more conditions using any
                                                                                    available variable

 Condition Logic                         Select                                     ALL must match (AND) / ANY must
                                                                                    match (OR)

 Available Condition Operators


 Operator                                                    Applies To

 equals / does not equal                                     Text, Number, Boolean

 contains / does not contain                                 Text

 is greater than / is less than                              Number, Date

 is empty / is not empty                                     Any

 is one of / is not one of                                   Text (user provides list of values)

 Example Configuration — Route by CSAT Score
    Branch: Promoter
    {{survey_rating}} is greater than 3
    Logic: ALL

    Branch: Detractor
    {{survey_rating}} is less than or equal to 3
    Logic: ALL

    Default Branch: Promoter

 Output

 No new variables created. Payload passes through unchanged. Workflow continues on matched branch only.



Wishup Internal — Confidential                                                                                                Page 5
 Node 3 — API Node
 What it does

 Makes a call to a connected external system — Pipedrive, Gmail, or Google Drive — fetches relevant data, and stores it
 as named variables for use by downstream nodes. This is how the workflow pulls live customer context from tools the
 team already uses.

 Configuration Fields


 Field                                   Type                                         Description

 Node Name                               Text                                         Label for this node (e.g. "Fetch
                                                                                      Pipedrive Contact", "Get Payment
                                                                                      Record")

 Connected App                           Select                                       Pipedrive / Gmail / Google Drive (only
                                                                                      connected apps appear here)

 Action                                  Select                                       Depends on app — see below

 Lookup By                               Select                                       Which field to use as the lookup key

 Lookup Value                            Variable or Text                             The value to look up — typically a
                                                                                      variable from the Trigger (e.g.
                                                                                      `{{customer_email}}`)

 Fields to Fetch                         Multi-select                                 Specific fields to retrieve from the record

 Store As Prefix                         Text                                         Prefix applied to all output variable
                                                                                      names (e.g. prefix "contact" creates
                                                                                      `{{contact_name}}`,
                                                                                      `{{contact_deal_stage}}`)

 If Not Found                            Select                                       Continue workflow / Stop workflow /
                                                                                      Follow fallback path

 Available Actions by App


 App                                                          Available Actions

 Pipedrive                                                    Get Contact, Get Organisation, Get Deal, Get Activity

 Gmail                                                        Get Latest Email in Thread, Check Email Exists, Get
                                                              Attachment

 Google Drive                                                 Get File Metadata, Get File Link, Check File Exists

 Output Variables

 All output variable names are determined by the Store As Prefix combined with the fetched field name. Examples with
 prefix "contact":


 Variable                                                     Description

 `{{contact_name}}`                                           Full name from Pipedrive contact

 `{{contact_email}}`                                          Email address

 `{{contact_org_name}}`                                       Organisation name linked to the contact

 `{{contact_deal_stage}}`                                     Current deal stage

 `{{contact_owner_name}}`                                     Pipedrive owner of the contact

 `{{contact_last_activity_date}}`                             Date of last activity




Wishup Internal — Confidential                                                                                                Page 6
 These variables can then be used in any downstream node — in Decision Node conditions, in AI Call prompts, in email
 subject lines and body copy.



 Node 4 — Send Email
 What it does

 Sends an email to one or more recipients from a connected Gmail account. Supports dynamic content using variables in
 both subject and body, optional survey embedding, and file attachments. Nothing is auto-sent without the workflow being
 in Active state.

 Configuration Fields


 Field                                    Type                                      Description

 Node Name                                Text                                      Label for this node (e.g. "Send CSAT
                                                                                    Survey", "Send Payment Reminder")

 From                                     Select                                    Connected Gmail account to send from.
                                                                                    Accounts configured at backend,
                                                                                    available here as a picklist.

 To                                       Variable or Text                          Recipient email — typically
                                                                                    `{{customer_email}}` or a static address

 CC                                       Variable or Text                          Optional — CC recipients

 Reply To                                 Variable or Text                          Optional — if replies should go to a
                                                                                    different address

 Subject                                  Rich Text                                 Email subject line. Supports inline
                                                                                    `{{variables}}`.

 Body                                     Rich Text Editor                          Full email body. Supports inline
                                                                                    `{{variables}}`, formatting, hyperlinks. No
                                                                                    markdown artifacts in output.

 Attachments                              File selector                             Attach files from Google Drive (via file
                                                                                    link variable or direct picker) or static
                                                                                    uploads

 Include Survey                           Toggle                                    ON / OFF — enables the embedded
                                                                                    survey builder within this node




 Survey Builder (when Include Survey = ON)
 The survey is configured directly within the Send Email node. No external form tool is required. A preview renders in real
 time on the right side of the configuration panel as fields are added.

 Survey Configuration Fields


 Field                                    Type                                      Description

 Survey Title                             Text                                      Shown at the top of the survey

 Survey Description                       Text                                      Optional subtitle or instruction for the
                                                                                    respondent

 Questions                                Editable list                             One or more questions — see question
                                                                                    types below

 Submit Button Label                      Text                                      Default: "Submit Feedback"

 Thank You Message                        Text                                      Shown to the customer after submission




Wishup Internal — Confidential                                                                                             Page 7
 Field                                    Type                                      Description

 Response Destination                     Select                                    Where submitted responses are sent —
                                                                                    Wishup Internal DB / a specified Google
                                                                                    Sheet / both

 Survey Link Variable                     Auto                                      System generates `{{survey_link}}` —
                                                                                    this variable can be placed anywhere in
                                                                                    the email body

 Question Types


 Type                                     Description                               Fields

 Rating Scale                             1 to 5 or 1 to 10 numeric rating          Label (e.g. "How satisfied are you?"),
                                                                                    Scale range, Low label, High label

 Multiple Choice                          Single select from defined options        Question text, Options list, Allow other =
                                                                                    Yes/No

 Multi Select                             Multiple selections allowed               Question text, Options list

 Short Text                               Free text response, single line           Question text, Placeholder text

 Long Text                                Free text response, multi-line            Question text, Placeholder text

 Yes / No                                 Binary choice                             Question text

 Survey Preview

 As the user configures questions, a live preview panel shows exactly how the survey will appear to the customer —
 including question layout, input fields, and the submit button. The preview updates in real time with every change.

 Output Variables


 Variable                                                       Description

 `{{survey_link}}`                                              Unique URL for this survey instance — embed in email body

 `{{email_sent_at}}`                                            Timestamp when the email was sent

 `{{email_status}}`                                             SENT / FAILED




 Node 5 — Add Delay
 What it does
 Pauses the workflow for a defined period before the next node executes. Used to wait for a customer action (survey
 response, payment) before checking and following up.

 The Delay node itself does not check anything. It simply pauses. A Decision Node placed after it checks the condition —
 whether a response came in, whether a payment was made — and routes the workflow accordingly.

 Configuration Fields


 Field                                    Type                                      Description

 Node Name                                Text                                      Label for this node (e.g. "Wait 24
                                                                                    Hours", "Wait 3 Days")

 Duration                                 Number                                    How long to wait

 Unit                                     Select                                    Minutes / Hours / Days

 Wait Until                               Select                                    Duration passes / Specific time of day
                                                                                    after duration passes (e.g. wait 1 day,
                                                                                    then continue at 9 AM)



Wishup Internal — Confidential                                                                                           Page 8
 Field                                     Type                                      Description

 Time of Day                               Time picker                               Only shown when Wait Until = Specific
                                                                                     time of day

 Timezone                                  Select                                    Defaults to account timezone

 Output Variables


 Variable                                                       Description

 `{{delay_start}}`                                              Timestamp when the delay began

 `{{delay_end}}`                                                Timestamp when the delay completed and workflow resumed




 Node 6 — AI Call
 What it does

 Sends a prompt to an AI model and returns one or more named output variables. Used to generate personalised email
 content, classify a customer's situation, summarise a thread, or make a reasoning-based decision that conditions alone
 cannot handle.

 Output variables from this node can be used anywhere downstream — in email subjects, body copy, Decision Node
 conditions, or record fields.

 Configuration Fields


 Field                                     Type                                      Description

 Node Name                                 Text                                      Label for this node (e.g. "Generate
                                                                                     Payment Reminder", "Personalise
                                                                                     CSAT Follow-up")

 Model                                     Select                                    Available AI models. Each listed with
                                                                                     speed and cost indicator. V1: Claude
                                                                                     Haiku (fast, low cost), Claude Sonnet
                                                                                     (balanced), GPT-4o (high capability).

 Token Limit                               Number                                    Maximum tokens the model can use in
                                                                                     its response. Configurable per node.

 Temperature                               Slider                                    0.0 (consistent and precise) to 1.0
                                                                                     (varied and creative). Recommended
                                                                                     0.3 for structured outputs, 0.6 for email
                                                                                     generation.

 System Instruction                        Rich Text                                 Sets the AI's role and standing
                                                                                     behaviour. Supports `{{variable}}`
                                                                                     injection.

 Prompt                                    Rich Text                                 The full instruction for this call. Fully
                                                                                     dynamic — any `{{variable}}` from the
                                                                                     payload can be injected inline.

 Output Variables                          Editable list                             One or more outputs the AI should
                                                                                     produce (see below)

 Output Variable Definition

 The user defines each output variable individually. The system instructs the AI to return each defined output, extracts
 them from the response, and stores them as named variables.

 For each output variable:




Wishup Internal — Confidential                                                                                              Page 9
 Field                                    Type                                      Description

 Variable Name                            Text                                      Name for this output — used as
                                                                                    `{{variable_name}}` downstream

 Format                                   Select                                    Plain Text / Boolean / Number / Date /
                                                                                    JSON

 Description                              Text                                      Plain language description of what this
                                                                                    output should contain — injected into
                                                                                    the prompt as a structured instruction

 Null Handling                            Select                                    What to do if empty — Continue / Stop
                                                                                    workflow / Use default value

 Default Value                            Text                                      Used when null handling = Use default
                                                                                    value

 Example — Generate Payment Reminder Email

 Prompt:
    Write a short, professional payment reminder email for the following customer.

    Customer Name: {{contact_name}}
    Organisation: {{contact_org_name}}
    Amount Due: {{payment_amount}}
    Due Date: {{payment_due_date}}
    Days Overdue: {{days_overdue}}
    Account Manager: {{account_manager_name}}

    Keep it under 5 lines. Warm but clear on the urgency.
    Do not use bullet points. Do not use em dashes.

 Output Variables defined:
    email_body Plain Text Full body of the payment reminder email
    email_subject Plain Text Subject line for the payment reminder
    urgency_level Plain Text LOW, MEDIUM, or HIGH based on days overdue

 These outputs are then available as {{email_body}}, {{email_subject}}, and {{urgency_level}} in all
 downstream nodes — directly injectable into the Send Email node's subject and body fields.



 Node 7 — Get Record
 What it does

 Fetches a record from Wishup's internal system — an Organisation, Subscription, VA, or Feedback record — using a
 lookup field and stores the result as named variables. This is the equivalent of the API Node but for internal Wishup data
 rather than external tools.

 Used in the Response Capture workflow to find the right organisation and subscription before creating or updating a
 feedback entry.

 Configuration Fields


 Field                                    Type                                      Description

 Node Name                                Text                                      Label for this node (e.g. "Get
                                                                                    Organisation Record", "Get
                                                                                    Subscription")

 Record Type                              Select                                    Organisation / Subscription / VA /
                                                                                    Feedback Response




Wishup Internal — Confidential                                                                                           Page 10
 Field                                  Type                                      Description

 Lookup By                              Select                                    Which field to search by — Email /
                                                                                  Organisation ID / Subscription ID / VA
                                                                                  Name

 Lookup Value                           Variable or Text                          The value to search — typically a
                                                                                  variable (e.g. `{{event_payload.email}}`)

 Fields to Fetch                        Multi-select                              Which specific fields from the record to
                                                                                  retrieve

 Store As Prefix                        Text                                      Prefix for all output variable names (e.g.
                                                                                  "org" → `{{org_name}}`, `{{org_id}}`,
                                                                                  `{{org_status}}`)

 If Not Found                           Select                                    Continue / Stop workflow / Follow
                                                                                  fallback path

 Output Variables (example with prefix "org")


 Variable                                                   Description

 `{{org_id}}`                                               Internal organisation ID

 `{{org_name}}`                                             Organisation name

 `{{org_status}}`                                           Active / Churned / On Hold

 `{{org_assigned_va}}`                                      Name of the assigned VA

 `{{org_subscription_tier}}`                                Current subscription plan

 `{{org_csm_email}}`                                        CSM responsible for this account

 `{{org_last_csat_date}}`                                   Date of last CSAT response if available




 Node 8 — Create Record
 What it does

 Creates a new record in Wishup's internal system. Used when the Get Record node confirms no existing record is found
 and a new entry needs to be initialised — for example, creating the first feedback record for an organisation.

 Configuration Fields


 Field                                  Type                                      Description

 Node Name                              Text                                      Label for this node (e.g. "Create
                                                                                  Feedback Record")

 Record Type                            Select                                    Organisation / Subscription / VA /
                                                                                  Feedback Response

 Fields                                 Editable list                             Field name + value for each field in the
                                                                                  new record

 Field Value                            Variable or Text                          Map to a variable (e.g.
                                                                                  `{{survey_rating}}`) or enter a static
                                                                                  value

 On Duplicate                           Select                                    What to do if a matching record already
                                                                                  exists — Skip / Update instead / Create
                                                                                  anyway

 Example — Create Feedback Response Record
    Record Type: Feedback Response
    Fields:


Wishup Internal — Confidential                                                                                             Page 11
    organisation_id → {{org_id}}
    rating → {{event_payload.rating}}
    submitted_at → {{trigger_time}}
    survey_type → "CSAT"
    comments → {{event_payload.comments}}
    va_name → {{org_assigned_va}}

 Output Variables


 Variable                                                     Description

 `{{created_record_id}}`                                      ID of the newly created record

 `{{create_status}}`                                          SUCCESS / FAILED / SKIPPED




 Node 9 — Update Record
 What it does

 Finds an existing record in Wishup's internal system and updates one or more of its fields. Used when a feedback record
 already exists for an organisation and needs to be updated with the latest survey rating, date, or comments.

 Configuration Fields


 Field                                   Type                                      Description

 Node Name                               Text                                      Label for this node (e.g. "Update CSAT
                                                                                   Rating")

 Record Type                             Select                                    Organisation / Subscription / VA /
                                                                                   Feedback Response

 Find Record By                          Select                                    Which field to use to locate the record

 Lookup Value                            Variable or Text                          The value to match — typically
                                                                                   `{{org_id}}` or `{{created_record_id}}`

 Fields to Update                        Editable list                             Field name + new value for each field
                                                                                   being updated

 Field New Value                         Variable or Text                          Map to a variable or enter a static value

 If Record Not Found                     Select                                    Stop workflow / Create new record
                                                                                   instead / Continue without updating

 Example — Update Existing Feedback Record
    Record Type: Feedback Response
    Find By: organisation_id
    Lookup Value: {{org_id}}
    Fields to Update:
    rating → {{event_payload.rating}}
    last_updated_at → {{trigger_time}}
    comments → {{event_payload.comments}}

 Output Variables


 Variable                                                     Description

 `{{updated_record_id}}`                                      ID of the updated record

 `{{update_status}}`                                          SUCCESS / FAILED / NOT_FOUND




Wishup Internal — Confidential                                                                                          Page 12
   6. Testing and Preview Functionality
 Testing is a first-class feature of the Workflow Builder. No workflow should go live without being validated. Two
 mechanisms are provided.



 6.1 Test Data Panel
 A Test Data button sits in the top right of the workflow builder screen. Clicking it opens a side panel where the user
 configures input values that simulate the trigger firing for a specific customer.

 The test data panel matches the output variables of the Trigger node. Every variable the Trigger would normally produce
 from a real event can be set manually here for testing purposes.

 Example Test Data Panel for a Time-Based Trigger:
    customer_email meera@clientco.in
    customer_name Meera Kapoor
    org_name ClientCo
    trigger_time 2026-05-14T09:00:00
    subscription_tier Standard
    va_name Shruti Verma

 Once test data is saved, the workflow can be run in Test Mode — which executes the full workflow using these values
 instead of live data. No real emails are sent in Test Mode. All Send Email nodes output a preview instead of dispatching.
 All Create / Update Record nodes run against a sandboxed test record, not production data.



 6.2 Node-Level Output Preview
 Every node in the builder has an eye icon on its top right corner. Clicking this icon — after test data has been configured
 and the workflow has been run in Test Mode — opens a preview panel showing:

 • All output variables this node produced for the test run
 • The resolved value of each variable
 • Whether null handling was triggered on any output
 • Which branch was followed (for Decision Nodes)
 Example — Eye icon preview on AI Call node:
    Output Variables — Test Run Result

    email_subject "Payment Reminder — Invoice Due Tomorrow, ClientCo"
    email_body "Hi Meera, just a quick note that your invoice of..."
    urgency_level "HIGH"

    Token usage: 312 / 600 limit
    Model: Claude Sonnet
    Status: SUCCESS

 Example — Eye icon preview on Decision Node:
    Branches Evaluated

    ✓ Overdue (MATCHED)
    Condition: {{days_overdue}} is greater than 0 → TRUE

    ✗ Paid (not matched)
    Condition: {{payment_status}} equals PAID → FALSE

    Branch followed: Overdue

 Example — Eye icon preview on Send Email node:




Wishup Internal — Confidential                                                                                            Page 13
    Email Preview

    From: ops@wishup.co
    To: meera@clientco.in
    Subject: Payment Reminder — Invoice Due Tomorrow, ClientCo

    Body:
    Hi Meera,

    Just a quick note that your invoice of ■45,000 is due tomorrow,
    May 15. Please let us know if you have any questions.

    Thanks,
    Wishup Ops

    Survey: Not included in this node
    Status: PREVIEW ONLY — not sent (Test Mode)

 The preview is read-only. The user closes the panel and continues editing the node if changes are needed.




   7. Complete Workflow Examples

 Workflow 1 — CSAT Survey (Outreach)
    TRIGGER (Time Based)
    Schedule: Monthly
    Filter: Subscription Status = Active AND VA Start Date >= 30 days ago
    ↓
    API NODE — "Fetch Pipedrive Contact"
    App: Pipedrive
    Action: Get Contact
    Lookup By: Email → {{customer_email}}
    Store As: contact
    ↓
    AI CALL — "Personalise CSAT Email"
    Model: Claude Sonnet | Token Limit: 400
    Prompt: Write a short, warm CSAT survey invite for {{contact_name}}
    from {{contact_org_name}}, mentioning their VA {{va_name}}.
    Keep it under 4 lines.
    Outputs:
    email_body Plain Text Personalised email body
    email_subject Plain Text Subject line
    ↓
    SEND EMAIL — "Send CSAT Survey"
    From: ops@wishup.co
    To: {{customer_email}}
    Subject: {{email_subject}}
    Body: {{email_body}} + {{survey_link}}
    Survey: Included
    Question 1: Rating Scale 1–5 "How satisfied are you with your VA?"
    Question 2: Long Text "Any comments or suggestions?"
    Response Destination: Wishup Internal DB
    ↓
    ADD DELAY
    Duration: 1 Day
    ↓
    DECISION NODE — "Did They Respond?"
    Branch: RESPONDED
    {{survey_response_received}} equals true
    Branch: NO RESPONSE (default)
    ↓ ↓
    END SEND EMAIL — "Follow-up"
    From: ops@wishup.co


Wishup Internal — Confidential                                                                               Page 14
    To: {{customer_email}}
    Subject: "Quick reminder — we'd love your feedback"
    Body: Short follow-up referencing the original survey




 Workflow 2 — Survey Response Capture
    TRIGGER (Event Based)
    Source: Wishup Internal System
    Event: Form Response Received
    Filter: Survey Type = CSAT
    ↓
    GET RECORD — "Get Organisation"
    Record Type: Organisation
    Lookup By: Email → {{event_payload.email}}
    Store As: org
    ↓
    DECISION NODE — "Feedback Record Exists?"
    Branch: EXISTS
    {{org_last_csat_date}} is not empty
    Branch: NEW (default)
    ↓ ↓
    UPDATE RECORD CREATE RECORD
    Find By: org_id Record Type: Feedback Response
    Update: Fields:
    rating → org_id → {{org_id}}
    {{event_payload rating → {{event_payload.rating}}
    .rating}} submitted_at → {{trigger_time}}
    last_updated_at survey_type → "CSAT"
    → {{trigger_time}}




   8. Success Metrics

 Operational

 Metric                                   Target                                     How Measured

 Customer communication errors (blank     Reduce by 90% within 60 days of launch     Error count from email logs pre and post
 emails, duplicate sends)                                                            launch

 Time to modify a customer                From 3–5 days (backend ticket) to under    Ticket volume + team survey
 communication                            30 minutes (self-serve)

 CSAT survey send consistency             100% of eligible active accounts receive   Survey send log vs eligible account list
                                          survey monthly

 Payment reminder coverage                100% of overdue accounts receive at        Reminder log vs overdue account report
                                          least one reminder


 Product

 Metric                                   Target                                     How Measured

 Workflows configured by ops team in      At least 5 active workflows                Workflow builder activity log
 first 30 days

 Workflows running without errors         > 95% of runs complete successfully        Run log error rate

 Test mode usage before activation        > 80% of workflows tested before going     Test run count vs activation count
                                          live

 Node preview used during configuration   Tracked per session                        Eye icon click events


Wishup Internal — Confidential                                                                                            Page 15
 Data Quality

 Metric                                   Target                                    How Measured

 Feedback records created or updated      100% of form submissions result in a DB   Form submission count vs record write
 on survey response                       record                                    count

 Records with missing org linkage         < 2%                                      Get Record not-found rate in Workflow 2




   9. Engineering Breakdown

 Epic 1 — Workflow Builder Core Runtime
 • E1-T1: Workflow definition schema — nodes, edges, branches, variable store
 • E1-T2: Sequential execution engine — node-by-node with payload and variable passing
 • E1-T3: Branch activation and downstream filtering
 • E1-T4: Workflow state management — Draft / Active / Paused / Error
 • E1-T5: Delay execution engine — pause and resume with time-based scheduling
 • E1-T6: Auto run logging — captures every run regardless of outcome
 • E1-T7: Test mode runtime — sandboxed execution, no real sends or DB writes

 Epic 2 — Trigger Node
 • E2-T1: Time-based trigger — scheduler with customer filter evaluation
 • E2-T2: Event-based trigger — webhook listener for internal and external events
 • E2-T3: Condition-based trigger — periodic record evaluation with condition matching
 • E2-T4: Test data panel UI — configurable input values for test runs

 Epic 3 — Decision Node
 • E3-T1: Condition evaluator — all operator types across variable formats
 • E3-T2: Branch resolution — ordered evaluation, first match, default fallback
 • E3-T3: Multi-Decision-Node support in one workflow

 Epic 4 — API Node
 • E4-T1: Pipedrive integration — auth, Get Contact, Get Organisation, Get Deal
 • E4-T2: Gmail integration — Get Latest Email, Check Email Exists
 • E4-T3: Google Drive integration — Get File Metadata, Get File Link
 • E4-T4: Variable prefix store — field extraction and naming

 Epic 5 — Send Email Node
 • E5-T1: Gmail send via connected account — OAuth, picklist of connected accounts
 • E5-T2: Dynamic subject and body — variable resolution before send
 • E5-T3: Survey builder UI — question types, live preview panel, submit configuration
 • E5-T4: Survey link generation — unique URL per workflow run per customer
 • E5-T5: Survey response webhook — capture submission and write to destination
 • E5-T6: Attachment support — Google Drive picker and static upload

 Epic 6 — AI Call Node
 • E6-T1: Model selector and API integrations — Claude, GPT-4o


Wishup Internal — Confidential                                                                                       Page 16
 • E6-T2: Variable resolver — replace all {{variable}} references before sending
 • E6-T3: Output schema executor — extract named outputs from AI response
 • E6-T4: Null handler — per-variable handling for empty responses
 • E6-T5: Token limit and temperature configuration per node

 Epic 7 — Get, Create, Update Record Nodes
 • E7-T1: Internal record schema — Organisation, Subscription, VA, Feedback Response
 • E7-T2: Get Record — lookup API, field selector, prefix-based variable store
 • E7-T3: Create Record — field mapping, duplicate handling, ID output
 • E7-T4: Update Record — find by field, partial update, not-found handling

 Epic 8 — Testing and Preview
 • E8-T1: Eye icon — node output preview panel, triggered after test run
 • E8-T2: Test run execution — full pipeline in sandboxed mode
 • E8-T3: Send Email preview — renders resolved subject, body, survey in preview panel instead of sending
 • E8-T4: Decision Node preview — shows which branch was matched and why


 End of PRD — Wishup Workflow Builder v1.0

 Scope: Internal Operations. Designed for future extension to customer-facing teams.




Wishup Internal — Confidential                                                                              Page 17
