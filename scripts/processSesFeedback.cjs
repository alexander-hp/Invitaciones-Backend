const mongoose = require('mongoose');
const { SQSClient, ReceiveMessageCommand, DeleteMessageCommand } = require('@aws-sdk/client-sqs');
const env = require('../src/config/env');
const { recordFeedback } = require('../src/services/emailConsent');
const EmailSuppression = require('../src/models/EmailSuppression');

function parseFeedback(body, topicArn, source) {
  const envelope = JSON.parse(body);
  if (envelope.Type !== 'Notification' || envelope.TopicArn !== topicArn) throw Error('Unexpected SNS topic');
  if (envelope.Message === 'Successfully validated SNS topic for Amazon SES event publishing.') return null;
  const message = JSON.parse(envelope.Message);
  if (message.mail?.source?.toLowerCase() !== source.toLowerCase()) throw Error('Unexpected SES sender');
  if (!['Bounce', 'Complaint'].includes(message.notificationType || message.eventType)) throw Error('Unexpected SES event');
  return message;
}

async function processBatch(client, { queueUrl, topicArn, source, wait = 10 }) {
  const response = await client.send(new ReceiveMessageCommand({ QueueUrl: queueUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: wait, VisibilityTimeout: 60 }));
  let processed = 0;
  let failed = 0;
  for (const item of response.Messages || []) {
    try {
      const message = parseFeedback(item.Body, topicArn, source);
      if (message) await recordFeedback(message);
      await client.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: item.ReceiptHandle }));
      processed++;
    } catch {
      // Leave failures for retry and eventual dead-letter queue; never log recipient details.
      failed++;
    }
  }
  return { processed, failed };
}

async function main() {
  const queueUrl = process.env.SES_FEEDBACK_QUEUE_URL;
  const topicArn = process.env.SES_FEEDBACK_TOPIC_ARN;
  const source = process.env.SES_FEEDBACK_SENDER;
  const region = process.env.AWS_REGION;
  const expectedDb = process.env.SES_FEEDBACK_DATABASE;
  if (!queueUrl || !topicArn || !source || !region || !process.env.MONGODB_URI || !expectedDb) throw Error('Feedback worker configuration is incomplete');
  if (new URL(env.mongoUri).pathname !== '/' + expectedDb) throw Error('Unexpected feedback database');
  await mongoose.connect(env.mongoUri);
  try {
    await EmailSuppression.init();
    const client = new SQSClient({ region });
    // Bounded execution for a systemd timer; failures remain available for retry.
    let processed = 0;
    let failed = 0;
    for (let batch = 0; batch < 10; batch++) {
      const result = await processBatch(client, { queueUrl, topicArn, source });
      processed += result.processed;
      failed += result.failed;
      if (!result.processed) break;
    }
    console.log(JSON.stringify({ processed, failed }));
    if (failed) process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) main().catch(() => { console.error('SES feedback worker failed'); process.exitCode = 1; });
module.exports = { parseFeedback, processBatch };
