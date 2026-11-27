# --- M7 Control room: sign-in (docs/briefs/m7-control-room-infra.md §4) ------------------------
# No self sign-up and no operator in Terraform: users come from scripts/add-operator.sh, so no
# email or password is in tfvars, state or git.

resource "aws_cognito_user_pool" "web" {
  name                = "${local.name_prefix}-web"
  user_pool_tier      = "ESSENTIALS" # Managed login v2 is not in the LITE tier.
  deletion_protection = "ACTIVE"     # Set to INACTIVE and apply before a destroy.

  # Plain usernames: neither username_attributes nor alias_attributes. An operator's username is
  # their email, and the shared demo account is not an email ("judge"); either setting would reject
  # one of the two. Cannot be changed after the pool exists.
  username_configuration {
    case_sensitive = false
  }

  auto_verified_attributes = ["email"]

  admin_create_user_config {
    allow_admin_create_user_only = true
  }

  # The demo account has no email, so nobody can reset its password from the sign-in page.
  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }

  mfa_configuration = "OPTIONAL"
  software_token_mfa_configuration {
    enabled = true
  }

  tags = { Name = "${local.name_prefix}-web" }
}

# Public client (browser): authorization code + PKCE, no secret. ALLOW_REFRESH_TOKEN_AUTH is the
# silent renew; ALLOW_ADMIN_USER_PASSWORD_AUTH needs IAM credentials and is for scripts/golden-path
# only. No USER_PASSWORD or SRP flow, and no aws.cognito.signin.user.admin scope: a judge's token
# cannot change the shared account's password or MFA.
resource "aws_cognito_user_pool_client" "web" {
  name         = "${local.name_prefix}-web"
  user_pool_id = aws_cognito_user_pool.web.id

  generate_secret                      = false
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "email"]
  supported_identity_providers         = ["COGNITO"]
  explicit_auth_flows                  = ["ALLOW_REFRESH_TOKEN_AUTH", "ALLOW_ADMIN_USER_PASSWORD_AUTH"]

  # Exact strings (locals.tf): code returns to <origin>/callback only; logout to <origin> or <origin>/.
  callback_urls = local.web_callback_urls
  logout_urls   = local.web_logout_urls

  access_token_validity  = 1
  id_token_validity      = 1
  refresh_token_validity = 1
  token_validity_units {
    access_token  = "hours"
    id_token      = "hours"
    refresh_token = "days"
  }

  enable_token_revocation       = true
  prevent_user_existence_errors = "ENABLED"
}

resource "aws_cognito_user_pool_domain" "web" {
  domain                = local.cognito_domain_prefix
  user_pool_id          = aws_cognito_user_pool.web.id
  managed_login_version = 2
}

# Managed login v2 serves no page for a client without a branding style.
resource "aws_cognito_managed_login_branding" "web" {
  user_pool_id                = aws_cognito_user_pool.web.id
  client_id                   = aws_cognito_user_pool_client.web.id
  use_cognito_provided_values = true
}

# Only a label: the web shows the shared-use notice to this group. No IAM role, no extra right.
resource "aws_cognito_user_group" "demo" {
  name         = local.cognito_demo_group
  description  = "Shared judge account: the web shows the shared-use notice. Grants nothing."
  user_pool_id = aws_cognito_user_pool.web.id
}
