# Business rules

Keep models immutable, including nested snapshots, dates and bigint. Validate both `create` and `fromData`. Distinguish invalid input from invariant violations. Keep I/O and frameworks outside domain.

- `MoneyVO` uses bigint minor units. Checkout restricts currencies and amounts further.
- `accountRole` defaults malformed roles to customer. `vendorTransitions` also checks payment method and status. Test allowed and denied cases.
- `ProductModel` defaults the stock badge threshold to 5. Automation defaults to 10. Keep these independent and test boundary quantities.
