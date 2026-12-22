# SES feedback and consent release gate

SES sender identity: `invitaciones@mail.velisse.kyndrasoft.com`. The
account is still in sandbox. No real bulk sending until the following
checks pass.

## Application

- Guests and collaborators: explicit confirmation of recipient permission.
  The guest authorization is bound to an email address and timestamp;
  import does not automatically grant it. Existing guests must authorize.
- Event mail includes an authenticated opt-out link. GET shows confirmation;
  POST records the opt-out. Reimport does not remove an opt-out. Directly
  requested pass emails still honor suppression. The token expires after
  one year; support must also be able to record a manual opt-out.
- Permanent bounces and complaints suppress the email globally. The
  suppression collection must be initialized before activation.
- Set EMAIL_CONSENT_REQUIRED=true on staging for acceptance tests and on
  production. Production SMTP SES also enforces this automatically.
- API_PUBLIC_BASE_URL must be the public HTTPS API URL including /api.

## Support-requested opt-out

After verifying the recipient's request, an authorized operator can run
`node scripts/recordEmailOptOut.cjs staging --confirm-recipient-opt-out`
or select `production` with the matching database credential.
Provide the JSON object via stdin over a protected session (not a command
argument or a shell history entry), with `email` and `eventId`. Use
`eventId: "*"` only if the recipient asked to stop all Velisse mail.
The script verifies the Atlas host and DB, confirms that an event exists
for an event-specific request, records a permanent hashed suppression,
and preserves previous complaint/bounce reasons. It does not log the
recipient or permit unsuppressing an address. Keep the support request
record in the restricted support system. Local regression:
`node scripts/testManualEmailOptOut.cjs`.

## Feedback worker

In us-east-1, SES configuration set velisse-transactional routes BOUNCE
and COMPLAINT to SNS velisse-ses-feedback-prod and SQS
velisse-ses-feedback-prod. SQS-managed encryption, 14-day retention,
60-second visibility, and a separate dead-letter queue with five attempts
are configured. Do not send staging mail through the production destination.

Deploy `node scripts/processSesFeedback.cjs` in the matching production
API image as a bounded periodic job (e.g. one minute). Supply only the
production MongoDB credential and dedicated SQS IAM credentials through
secret management; never copy them to Git or staging. Required settings:

```
NODE_ENV=production
MONGODB_URI=<production secret>
JWT_SECRET=<production secret>
AWS_REGION=us-east-1
SES_FEEDBACK_DATABASE=velisse_prod
SES_FEEDBACK_QUEUE_URL=<production queue URL>
SES_FEEDBACK_TOPIC_ARN=<production topic ARN>
SES_FEEDBACK_SENDER=invitaciones@mail.velisse.kyndrasoft.com
```

Worker principal: SQS ReceiveMessage and DeleteMessage for only the
production feedback queue. No SendMessage or SNS Publish rights.
Run only one worker per minute initially; investigate failed cycles,
queue age and dead-letter messages with restricted administrative access.
Set alarms for failures, backlog and reputation before enabling live mail.
The worker validates the SNS topic and sender, writes idempotently, and
acknowledges only after database persistence (or harmless SES validation).
Never log recipient addresses or unsubscribe tokens.

## Acceptance before SES production request

1. Deploy and test frontend consent, event mail and HTTPS opt-out endpoint.
2. Set up a separate staging feedback destination and credentials; confirm
   an official SES bounce and complaint flow through the worker into the
   isolated staging database. Check retry and duplicate delivery.
3. Verify the production worker uses only its own database and queue.
4. Verify reputation alarms, a working support process, and recipient
   permission. Then request production access through SES. Do not promise
   access approval until AWS grants it.

References:
https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html
https://docs.aws.amazon.com/ses/latest/dg/event-publishing-add-event-destination-sns.html
https://docs.aws.amazon.com/sns/latest/dg/subscribe-sqs-queue-to-sns-topic.html
