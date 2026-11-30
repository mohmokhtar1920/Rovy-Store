-- ROVY STORE: finance, return-refund, and review RPC hardening.
-- This migration is staged on an isolated Git branch. Do not apply to production
-- until schema/migration-history reconciliation and regression tests are complete.

-- A single remittance must not allocate the same order more than once.
-- The previous implementation checked each allocation against the same
-- outstanding balance before inserting any allocations, allowing duplicate
-- order_id entries to collectively over-allocate that order.
CREATE OR REPLACE FUNCTION public.admin_record_shipping_remittance(
  p_company_id bigint,
  p_remittance_date date,
  p_reference text,
  p_notes text,
  p_allocations jsonb
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $function$
DECLARE
  v_remittance_id bigint;
  v_amount numeric(12,2);
  v_item jsonb;
  v_order_id bigint;
  v_alloc numeric(12,2);
  v_remaining numeric(12,2);
  v_order_company bigint;
  v_status text;
BEGIN
  IF auth.uid() IS NULL OR coalesce(public.current_staff_role(),'')<>'owner' THEN
    RAISE EXCEPTION 'Access denied';
  END IF;
  IF p_allocations IS NULL OR jsonb_typeof(p_allocations)<>'array'
     OR jsonb_array_length(p_allocations)=0 THEN
    RAISE EXCEPTION 'حدد الطلبات التي يغطيها التحويل';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM (
      SELECT (value->>'order_id')::bigint AS order_id
      FROM jsonb_array_elements(p_allocations)
    ) allocations
    GROUP BY order_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'لا يمكن إضافة الطلب نفسه أكثر من مرة في التحويل الواحد';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM private.shipping_companies WHERE id=p_company_id
  ) THEN
    RAISE EXCEPTION 'شركة الشحن غير موجودة';
  END IF;

  v_amount:=0;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_allocations) LOOP
    v_order_id:=(v_item->>'order_id')::bigint;
    v_alloc:=(v_item->>'amount')::numeric;
    IF v_order_id IS NULL OR v_alloc IS NULL OR v_alloc<=0 THEN
      RAISE EXCEPTION 'قيمة توزيع غير صحيحة';
    END IF;
    SELECT o.shipping_company_id,o.status,
      greatest(
        greatest(
          coalesce(o.shipping_cod_due,greatest(o.total_price-coalesce(o.shipping_fee,0),0))
          -o.shipping_company_fee,
          0
        )-coalesce((
          SELECT sum(a.amount)
          FROM private.shipping_remittance_allocations a
          WHERE a.order_id=o.id
        ),0),
        0
      )
    INTO v_order_company,v_status,v_remaining
    FROM public.orders o
    WHERE o.id=v_order_id
    FOR UPDATE;
    IF NOT FOUND OR v_order_company<>p_company_id OR v_status<>'delivered' THEN
      RAISE EXCEPTION 'كل الطلبات المخصصة يجب أن تكون مسلّمة وتتبع نفس الشركة';
    END IF;
    IF v_alloc>v_remaining THEN
      RAISE EXCEPTION 'قيمة التوزيع أكبر من المتبقي على الطلب رقم %',v_order_id;
    END IF;
    v_amount:=v_amount+v_alloc;
  END LOOP;

  INSERT INTO private.shipping_remittances(
    company_id,remittance_date,amount,reference,notes,created_by
  )
  VALUES(
    p_company_id,coalesce(p_remittance_date,current_date),v_amount,
    nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),auth.uid()
  )
  RETURNING id INTO v_remittance_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_allocations) LOOP
    INSERT INTO private.shipping_remittance_allocations(remittance_id,order_id,amount)
    VALUES(
      v_remittance_id,
      (v_item->>'order_id')::bigint,
      (v_item->>'amount')::numeric
    );
  END LOOP;

  RETURN json_build_object(
    'success',true,'remittance_id',v_remittance_id,'amount',v_amount
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_record_shipping_remittance(bigint,date,text,text,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.admin_record_shipping_remittance(bigint,date,text,text,jsonb) TO authenticated;


-- Refunds must be based on the net amount paid for accepted items after the
-- order-level discount is proportionally allocated to the returned lines.
CREATE OR REPLACE FUNCTION public.admin_inspect_return_request(
  p_request_id bigint,
  p_items jsonb,
  p_notes text DEFAULT NULL
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $function$
DECLARE
  v_role text:=public.current_staff_role();
  v_req private.return_requests%rowtype;
  v_order public.orders%rowtype;
  v_item jsonb;
  v_line private.return_request_items%rowtype;
  v_qty integer;
  v_gross_accepted numeric(12,2):=0;
  v_refund_total numeric(12,2):=0;
  v_order_subtotal numeric(12,2):=0;
  v_has_variants boolean;
BEGIN
  IF auth.uid() IS NULL OR coalesce(v_role,'') NOT IN ('owner','manager') THEN
    RAISE EXCEPTION 'Owner or manager access required';
  END IF;
  SELECT * INTO v_req
  FROM private.return_requests
  WHERE id=p_request_id
  FOR UPDATE;
  IF NOT FOUND OR v_req.status<>'received' THEN
    RAISE EXCEPTION 'يجب استلام المرتجع قبل الفحص';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items)<>'array' THEN
    RAISE EXCEPTION 'بيانات الفحص غير صحيحة';
  END IF;
  IF jsonb_array_length(p_items)<>(
    SELECT count(*) FROM private.return_request_items WHERE return_request_id=p_request_id
  ) THEN
    RAISE EXCEPTION 'يجب مراجعة كل المنتجات في طلب المرتجع';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM (
      SELECT (value->>'return_item_id')::bigint AS item_id,count(*) AS qty
      FROM jsonb_array_elements(p_items)
      GROUP BY (value->>'return_item_id')::bigint
    ) x
    WHERE x.qty<>1
  ) OR EXISTS (
    SELECT 1
    FROM private.return_request_items ri
    WHERE ri.return_request_id=p_request_id
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_items) j
        WHERE (j->>'return_item_id')::bigint=ri.id
      )
  ) THEN
    RAISE EXCEPTION 'يجب إدخال كل بند مرة واحدة فقط';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id=v_req.order_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'الطلب الأصلي غير موجود';
  END IF;
  SELECT coalesce(sum(oi.price*oi.quantity),0)
  INTO v_order_subtotal
  FROM public.order_items oi
  WHERE oi.order_id=v_req.order_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    SELECT * INTO v_line
    FROM private.return_request_items
    WHERE id=(v_item->>'return_item_id')::bigint
      AND return_request_id=p_request_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'عنصر مرتجع غير صحيح';
    END IF;
    IF nullif(v_item->>'accepted_quantity','') IS NULL THEN
      RAISE EXCEPTION 'الكمية المقبولة مطلوبة لكل منتج';
    END IF;
    v_qty:=(v_item->>'accepted_quantity')::integer;
    IF v_qty<0 OR v_qty>v_line.requested_quantity THEN
      RAISE EXCEPTION 'الكمية المقبولة غير صحيحة';
    END IF;

    IF v_qty>0 THEN
      SELECT EXISTS(
        SELECT 1 FROM public.product_variants WHERE product_id=v_line.product_id
      ) INTO v_has_variants;
      IF v_line.size IS NOT NULL OR v_line.color IS NOT NULL OR v_has_variants THEN
        UPDATE public.product_variants
        SET stock=coalesce(stock,0)+v_qty
        WHERE product_id=v_line.product_id
          AND size IS NOT DISTINCT FROM v_line.size
          AND color IS NOT DISTINCT FROM v_line.color;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'لم يتم العثور على نفس المقاس واللون في المخزون للمنتج: %',
            v_line.product_name_snapshot;
        END IF;
      ELSE
        UPDATE public.products
        SET stock=stock+v_qty
        WHERE id=v_line.product_id;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'المنتج غير موجود بالمخزون: %',v_line.product_name_snapshot;
        END IF;
      END IF;
    END IF;

    UPDATE private.return_request_items
    SET accepted_quantity=v_qty,
        restocked_quantity=v_qty,
        inspection_note=nullif(btrim(coalesce(v_item->>'inspection_note','')),'')
    WHERE id=v_line.id;

    v_gross_accepted:=v_gross_accepted+(v_qty*v_line.unit_price);
  END LOOP;

  IF v_gross_accepted<=0 THEN
    UPDATE private.return_requests
    SET status='rejected',
        inspected_by=auth.uid(),
        inspected_at=now(),
        inspection_notes=coalesce(
          nullif(btrim(coalesce(p_notes,'')),''),
          'لم يتم قبول أي منتج بعد الفحص'
        ),
        refund_amount=0,
        updated_at=now()
    WHERE id=p_request_id;
    INSERT INTO private.return_request_events(
      return_request_id,from_status,to_status,actor_user_id,note
    )
    VALUES(p_request_id,'received','rejected',auth.uid(),'لم يتم قبول أي منتج بعد الفحص');
    RETURN json_build_object('success',true,'status','rejected','refund_amount',0);
  END IF;

  IF v_req.request_type='return' THEN
    IF v_order_subtotal<=0 THEN
      RAISE EXCEPTION 'لا يمكن حساب الخصم الموزع لأن إجمالي المنتجات الأصلي غير صحيح';
    END IF;
    v_refund_total:=round(
      greatest(
        v_gross_accepted
        - (coalesce(v_order.discount_amount,0)*v_gross_accepted/v_order_subtotal),
        0
      ),
      2
    );
  END IF;

  UPDATE private.return_requests
  SET status=CASE WHEN request_type='return' THEN 'inspected' ELSE 'exchange_pending' END,
      inspected_by=auth.uid(),
      inspected_at=now(),
      inspection_notes=nullif(btrim(coalesce(p_notes,'')),''),
      refund_amount=CASE WHEN request_type='return' THEN v_refund_total ELSE 0 END,
      updated_at=now()
  WHERE id=p_request_id;

  INSERT INTO private.return_request_events(
    return_request_id,from_status,to_status,actor_user_id,note
  )
  VALUES(
    p_request_id,
    'received',
    CASE WHEN v_req.request_type='return' THEN 'inspected' ELSE 'exchange_pending' END,
    auth.uid(),
    nullif(btrim(coalesce(p_notes,'')),'')
  );

  RETURN json_build_object(
    'success',true,
    'status',CASE WHEN v_req.request_type='return' THEN 'inspected' ELSE 'exchange_pending' END,
    'accepted_gross_amount',v_gross_accepted,
    'refund_amount',CASE WHEN v_req.request_type='return' THEN v_refund_total ELSE 0 END
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_inspect_return_request(bigint,jsonb,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.admin_inspect_return_request(bigint,jsonb,text) TO authenticated;


-- Administrative review RPCs are not public APIs. Their own role checks remain
-- in place, but anonymous callers should not be granted EXECUTE.
REVOKE ALL ON FUNCTION public.admin_list_reviews(text) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.admin_moderate_review(bigint,text) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.admin_reply_review(bigint,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.admin_list_reviews(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_moderate_review(bigint,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reply_review(bigint,text) TO authenticated;
