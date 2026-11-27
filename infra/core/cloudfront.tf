# --- M7 Control room: CloudFront (docs/briefs/m7-control-room-infra.md §8) ---------------------
# Serves the private web bucket (s3.tf) through Origin Access Control.

resource "aws_cloudfront_origin_access_control" "web" {
  name                              = "${local.name_prefix}-web"
  description                       = "Sirenus control room: CloudFront to the private web bucket."
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

data "aws_cloudfront_cache_policy" "optimized" {
  name = "Managed-CachingOptimized"
}

data "aws_cloudfront_response_headers_policy" "security" {
  name = "Managed-SecurityHeadersPolicy"
}

resource "aws_cloudfront_distribution" "web" {
  #checkov:skip=CKV_AWS_68:No WAF in the MVP (brief cost): public static files only; the API has its own throttles.
  #checkov:skip=CKV2_AWS_47:Same: no WAF.
  #checkov:skip=CKV_AWS_86:No access logs: public static files.
  #checkov:skip=CKV_AWS_174:Default *.cloudfront.net certificate (owner decision 1); CloudFront sets its TLS policy.
  #checkov:skip=CKV2_AWS_42:Same: no custom domain in the MVP.
  #checkov:skip=CKV_AWS_310:One S3 origin; no failover needed.
  #checkov:skip=CKV_AWS_374:Judges can be in any country.
  comment             = "${local.name_prefix} control room"
  enabled             = true
  is_ipv6_enabled     = true
  http_version        = "http2and3"
  price_class         = "PriceClass_100"
  default_root_object = "index.html"

  origin {
    origin_id                = "web"
    domain_name              = aws_s3_bucket.web.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.web.id
  }

  default_cache_behavior {
    target_origin_id           = "web"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    viewer_protocol_policy     = "redirect-to-https"
    cache_policy_id            = data.aws_cloudfront_cache_policy.optimized.id
    response_headers_policy_id = data.aws_cloudfront_response_headers_policy.security.id
  }

  # SPA paths, including /light (virtual-light). S3 answers 403 for a missing key because CloudFront
  # has no s3:ListBucket. TTL 0: a path requested before the first deploy must not stay broken.
  dynamic "custom_error_response" {
    for_each = toset([403, 404])
    content {
      error_code            = custom_error_response.value
      response_code         = 200
      response_page_path    = "/index.html"
      error_caching_min_ttl = 0
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = true
  }

  tags = { Name = "${local.name_prefix}-web" }
}
