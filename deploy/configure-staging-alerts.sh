#!/usr/bin/env bash
set -Eeuo pipefail
export AWS_DEFAULT_REGION=us-east-1 AWS_PAGER=''
account=$(aws sts get-caller-identity --query Account --output text)
topic=arn:aws:sns:us-east-1:$account:velisse-operations-alerts
distribution=E6Y3O3H11SY4D
test "$(aws cloudfront get-distribution --id "$distribution" --query Distribution.DomainName --output text)" = d3rcpqu85e5dwp.cloudfront.net

for environment in staging prod; do
  aws cloudwatch put-metric-alarm --alarm-name "velisse-ses-$environment-backlog" \
    --namespace AWS/SQS --metric-name ApproximateAgeOfOldestMessage \
    --dimensions Name=QueueName,Value="velisse-ses-feedback-$environment" \
    --statistic Maximum --period 300 --evaluation-periods 2 --datapoints-to-alarm 2 \
    --threshold 300 --comparison-operator GreaterThanOrEqualToThreshold \
    --treat-missing-data notBreaching --alarm-actions "$topic" --ok-actions "$topic"
  aws cloudwatch put-metric-alarm --alarm-name "velisse-ses-$environment-dlq" \
    --namespace AWS/SQS --metric-name ApproximateNumberOfMessagesVisible \
    --dimensions Name=QueueName,Value="velisse-ses-feedback-$environment-dlq" \
    --statistic Maximum --period 300 --evaluation-periods 1 --threshold 1 \
    --comparison-operator GreaterThanOrEqualToThreshold --treat-missing-data notBreaching \
    --alarm-actions "$topic" --ok-actions "$topic"
done

for spec in 'bounce:Reputation.BounceRate:0.03' 'complaint:Reputation.ComplaintRate:0.0005'; do
  IFS=: read -r name metric threshold <<< "$spec"
  aws cloudwatch put-metric-alarm --alarm-name "velisse-ses-$name-rate" \
    --namespace AWS/SES --metric-name "$metric" --statistic Average --period 900 \
    --evaluation-periods 2 --threshold "$threshold" --comparison-operator GreaterThanOrEqualToThreshold \
    --treat-missing-data notBreaching --alarm-actions "$topic" --ok-actions "$topic"
done

aws cloudwatch put-metric-alarm --alarm-name velisse-staging-cloudfront-5xx \
  --namespace AWS/CloudFront --metric-name 5xxErrorRate \
  --dimensions Name=DistributionId,Value="$distribution" Name=Region,Value=Global \
  --statistic Average --period 300 --evaluation-periods 2 --threshold 1 \
  --comparison-operator GreaterThanOrEqualToThreshold --treat-missing-data notBreaching \
  --alarm-actions "$topic" --ok-actions "$topic"

for spec in 'velisse-cpu-high:CPUUtilization:GreaterThanOrEqualToThreshold:75:3:missing' \
  'velisse-burst-low:BurstCapacityPercentage:LessThanOrEqualToThreshold:20:3:missing' \
  'velisse-health-failed:StatusCheckFailed:GreaterThanOrEqualToThreshold:1:2:breaching'; do
  IFS=: read -r name metric comparison threshold periods missing <<< "$spec"
  aws lightsail put-alarm --alarm-name "$name" --monitored-resource-name velisse-prod \
    --metric-name "$metric" --comparison-operator "$comparison" --threshold "$threshold" \
    --evaluation-periods "$periods" --datapoints-to-alarm "$periods" --treat-missing-data "$missing" \
    --contact-protocols Email --notification-triggers ALARM OK --notification-enabled
done

aws cloudwatch describe-alarms --alarm-name-prefix velisse- \
  --query 'MetricAlarms[].{name:AlarmName,state:StateValue,threshold:Threshold}' --output table
