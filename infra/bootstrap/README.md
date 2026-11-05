# infra/bootstrap

Creates the GitHub OIDC provider and the CI deploy role. The owner applies it by hand, once. CI never runs it, and the deploy role cannot read its state.

The state bucket already exists and is not managed here. This stack keeps its own state in that bucket, under `bootstrap/`.

## Apply

Use an admin session in account `430118860011`:

```bash
cd infra/bootstrap
terraform init
terraform apply -var github_repository=<owner>/<repo>
```

An account can have only one provider per OIDC URL. If this account already has a GitHub one, the apply fails. Import it first:

```bash
terraform import -var github_repository=<owner>/<repo> \
  aws_iam_openid_connect_provider.github \
  arn:aws:iam::430118860011:oidc-provider/token.actions.githubusercontent.com
```

## Rules for the other stacks

The deploy role only works if these hold:

| Thing | Rule |
| --- | --- |
| Resource names | Start with `sirenus-dev-` or `sirenus-demo-` |
| Log groups | `/aws/lambda/<name>`, `/aws/vendedlogs/<name>` or `/aws/apigateway/<name>`, where `<name>` follows the rule above |
| SSM parameters | Under `/sirenus/dev/` or `/sirenus/demo/` |
| IAM roles | Set `permissions_boundary` to the `workload_boundary_arn` output |
| State keys | Under `core/`, `demo/` or a Terraform workspace (`env:/`) |
| Regions | `ap-southeast-1` and `us-east-1` |

## Who can assume the role

Only GitHub Actions runs from the repo in `github_repository`, in one of these contexts: the `main` branch, or a job with `environment: dev` or `environment: demo`.

A workflow on any branch can name an environment, so in GitHub set the `demo` environment's deployment branches to `main` only. Otherwise a feature branch could deploy to demo.

Pull request runs are not trusted, because this role can apply changes.

## Changing permissions

A new AWS service in `infra/core` or `infra/demo` means adding it to `deploy_policies.tf`, and to `workload_boundary.tf` if a workload calls it at runtime, then re-applying by hand.
