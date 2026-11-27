# --- M7 Control room: static web bucket (docs/briefs/m7-control-room-infra.md §8) --------------
# Private bucket behind CloudFront (cloudfront.tf). Terraform writes config.json only; the build is
# uploaded by scripts/deploy-web.sh, which never touches config.json.

resource "aws_s3_bucket" "web" {
  #checkov:skip=CKV_AWS_18:Public static build; S3 access logs add cost and nothing to see.
  #checkov:skip=CKV_AWS_21:Versioning off (brief): the build is reproducible with scripts/deploy-web.sh.
  #checkov:skip=CKV_AWS_144:Replication is out of scope; the build is reproducible.
  #checkov:skip=CKV_AWS_145:SSE-S3 (brief): the content is public.
  #checkov:skip=CKV2_AWS_61:No lifecycle: deploy-web.sh deletes old files.
  #checkov:skip=CKV2_AWS_62:No consumer for bucket events.
  bucket        = "${local.name_prefix}-web-${data.aws_caller_identity.current.account_id}"
  force_destroy = true # Holds only the rebuildable static build and config.json.

  tags = { Name = "${local.name_prefix}-web" }
}

resource "aws_s3_bucket_public_access_block" "web" {
  bucket = aws_s3_bucket.web.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "web" {
  bucket = aws_s3_bucket.web.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "web" {
  bucket = aws_s3_bucket.web.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

data "aws_iam_policy_document" "web_bucket" {
  statement {
    sid       = "CloudFrontRead"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.web.arn}/*"]

    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.web.arn]
    }
  }

  statement {
    sid       = "DenyPlainHttp"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.web.arn, "${aws_s3_bucket.web.arn}/*"]

    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "web" {
  bucket = aws_s3_bucket.web.id
  policy = data.aws_iam_policy_document.web_bucket.json

  depends_on = [aws_s3_bucket_public_access_block.web]
}

# Read by the web at start, so one build runs in any account. Keys are pinned in the control-room-ui
# design "Configuration catalogue"; none is a secret.
resource "aws_s3_object" "web_config" {
  #checkov:skip=CKV_AWS_186:SSE-S3 (brief): the content is public.
  bucket        = aws_s3_bucket.web.id
  key           = "config.json"
  content_type  = "application/json"
  cache_control = "no-cache"
  content = jsonencode({
    region           = var.region
    apiUrl           = aws_apigatewayv2_api.core.api_endpoint # No trailing slash.
    wsUrl            = local.ws_url
    userPoolId       = aws_cognito_user_pool.web.id
    userPoolClientId = aws_cognito_user_pool_client.web.id
    cognitoDomain    = local.cognito_domain # Host only, no scheme.
    tier1WaitSeconds = var.tier1_wait_seconds
    tier2WaitSeconds = var.tier2_wait_seconds
  })

  depends_on = [aws_s3_bucket_server_side_encryption_configuration.web]
}
