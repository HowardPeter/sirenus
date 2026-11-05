output "deploy_role_arn" {
  description = "role-to-assume for aws-actions/configure-aws-credentials."
  value       = aws_iam_role.deploy.arn
}

output "workload_boundary_arn" {
  description = "Set as permissions_boundary on every aws_iam_role in infra/core and infra/demo."
  value       = aws_iam_policy.workload_boundary.arn
}

output "github_oidc_provider_arn" {
  description = "The account's GitHub OIDC provider."
  value       = aws_iam_openid_connect_provider.github.arn
}
