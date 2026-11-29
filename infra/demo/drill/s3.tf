# --- /drill.json in the core web bucket ----------------------------------------
# The web reads it to turn the drill on. Destroying infra/demo (or drill_enabled = false) deletes it,
# and the web hides every drill control. no-cache, so no CloudFront invalidation is needed.
# callMode is a copy of the core's call_mode at demo apply time: re-apply infra/demo after changing it.

resource "aws_s3_object" "drill_json" {
  #checkov:skip=CKV_AWS_186:SSE-S3 (brief): the content is public.
  bucket                 = var.core.web_bucket
  key                    = "drill.json"
  content_type           = "application/json"
  cache_control          = "no-cache"
  server_side_encryption = "AES256"
  content = jsonencode({
    drillApiUrl = trimsuffix(aws_apigatewayv2_stage.drill.invoke_url, "/")
    callMode    = var.core.call_mode
  })

  tags = merge(var.tags, { Name = "${var.name_prefix}-drill-json" })
}
