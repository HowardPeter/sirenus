resource "aws_sqs_queue" "adapter_failures" {
  name                      = "${local.name_prefix}-cloudwatch-adapter-failures"
  sqs_managed_sse_enabled   = true
  message_retention_seconds = 1209600 # 14 days, the maximum.

  tags = { Name = "${local.name_prefix}-cloudwatch-adapter-failures" }
}
