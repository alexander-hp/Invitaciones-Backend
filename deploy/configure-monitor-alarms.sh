#!/usr/bin/env bash
set -Eeuo pipefail
export AWS_DEFAULT_REGION=us-east-1 AWS_PAGER=''
account=$(aws sts get-caller-identity --query Account --output text)
test "$account" = 206004621859
topic=arn:aws:sns:us-east-1:$account:velisse-operations-alerts
for spec in 'StagingReady:LessThanThreshold:1:2' 'ProductionReady:LessThanThreshold:1:2' 'MemoryUsedPercent:GreaterThanOrEqualToThreshold:85:2' \
  'DiskUsedPercent:GreaterThanOrEqualToThreshold:80:2' 'StagingFeedbackHealthy:LessThanThreshold:1:2' \
  'ProductionFeedbackHealthy:LessThanThreshold:1:2' \
  'StagingBackupAgeHours:GreaterThanOrEqualToThreshold:30:2' 'ProductionBackupAgeHours:GreaterThanOrEqualToThreshold:30:2'; do
  IFS=: read -r metric comparison threshold periods <<< "$spec"
  statistic=Maximum
  if [[ "$comparison" == LessThanThreshold ]]; then statistic=Minimum; fi
  aws cloudwatch put-metric-alarm --alarm-name "velisse-monitor-$metric" \
    --namespace Velisse/Operations --metric-name "$metric" --dimensions Name=Host,Value=velisse-prod \
    --statistic "$statistic" --period 300 --evaluation-periods "$periods" --datapoints-to-alarm "$periods" \
    --threshold "$threshold" --comparison-operator "$comparison" --treat-missing-data breaching \
    --alarm-actions "$topic" --ok-actions "$topic"
done
