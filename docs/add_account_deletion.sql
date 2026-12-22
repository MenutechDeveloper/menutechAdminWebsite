-- ============================================================================
-- Permanent account deletion (Google Play "delete account" requirement)
--
-- The admin panel (adminCustomer.html -> ELIMINAR) calls the `account-deletion`
-- Edge Function, which validates the caller, runs these two functions and then
-- deletes the Supabase Auth user with the Admin API.
--
--   mt_purge_account_content(target)  -> deletes the restaurant content owned by
--                                        the account and anonymizes the customer
--                                        data in orders and reservations.
--   mt_purge_account_profile(target)  -> deletes the profile row (billing,
--                                        delivery, promotions, Stripe links and
--                                        activity rows cascade).
--
-- Order and billing records stay in the database anonymized, as the legal page
-- explains. Both functions are SECURITY DEFINER and only run for a service-role
-- caller (the Edge Function) or an ADMIN/SUPERADMIN.
--
-- Run once in the Supabase SQL editor. It is idempotent.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.mt_has_column(p_table TEXT, p_column TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
          FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = p_table
           AND column_name = p_column
    );
$$;

-- Returns the caller role ('SERVICE_ROLE' for the Edge Function) or raises.
CREATE OR REPLACE FUNCTION public.mt_account_admin_role()
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    caller_role TEXT;
    jwt_role    TEXT := COALESCE(auth.jwt() ->> 'role', '');
BEGIN
    IF jwt_role = 'service_role' THEN
        RETURN 'SERVICE_ROLE';
    END IF;

    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Not authenticated';
    END IF;

    SELECT UPPER(TRIM(COALESCE(role, '')))
      INTO caller_role
      FROM public.profiles
     WHERE id = auth.uid();

    IF COALESCE(caller_role, '') NOT IN ('ADMIN', 'SUPERADMIN') THEN
        RAISE EXCEPTION 'Only ADMIN or SUPERADMIN can delete accounts';
    END IF;

    RETURN caller_role;
END;
$$;

CREATE OR REPLACE FUNCTION public.mt_purge_account_content(target_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    caller_role  TEXT;
    target_role  TEXT;
    owned        TEXT[][] := ARRAY[
        ['menutech_menus', 'user_id'],
        ['menutech_restaurants', 'user_id'],
        ['menutech_web_templates', 'user_id'],
        ['menutech_footers', 'user_id'],
        ['menutech_tickets', 'user_id'],
        ['menutech_physical_menus', 'user_id'],
        ['menutech_restaurant_locations', 'user_id'],
        ['menutech_delivery_zones', 'user_id'],
        ['menutech_promotions', 'user_id'],
        ['menutech_reservation_settings', 'user_id'],
        ['menutech_restaurant_payment_configs', 'user_id'],
        ['menutech_stripe_accounts', 'user_id'],
        ['menutech_subscriptions', 'user_id'],
        ['menutech_forms', 'user_id'],
        ['galeria', 'user_id'],
        ['menutech_user_activity', 'user_id']
    ];
    i            INT;
    tbl          TEXT;
    col          TEXT;
    affected     INT;
    sets         TEXT[];
    summary      JSONB := '{}'::jsonb;
BEGIN
    caller_role := public.mt_account_admin_role();

    IF caller_role <> 'SERVICE_ROLE' THEN
        IF target_user_id = auth.uid() THEN
            RAISE EXCEPTION 'You cannot delete your own account';
        END IF;

        SELECT UPPER(TRIM(COALESCE(role, '')))
          INTO target_role
          FROM public.profiles
         WHERE id = target_user_id;

        IF target_role IS NULL THEN
            RAISE EXCEPTION 'User not found';
        END IF;

        IF target_role = 'SUPERADMIN' AND caller_role <> 'SUPERADMIN' THEN
            RAISE EXCEPTION 'Only a SUPERADMIN can delete another SUPERADMIN';
        END IF;
    END IF;

    -- Form answers reference the form, not the user.
    IF to_regclass('public.menutech_forms_respuestas') IS NOT NULL
       AND to_regclass('public.menutech_forms') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public.menutech_forms_respuestas
                  WHERE form_id IN (SELECT id FROM public.menutech_forms WHERE user_id = $1)'
           USING target_user_id;
    END IF;

    FOR i IN 1 .. array_length(owned, 1) LOOP
        tbl := owned[i][1];
        col := owned[i][2];

        CONTINUE WHEN to_regclass('public.' || tbl) IS NULL;
        CONTINUE WHEN NOT public.mt_has_column(tbl, col);

        EXECUTE format('DELETE FROM public.%I WHERE %I = $1', tbl, col) USING target_user_id;
        GET DIAGNOSTICS affected = ROW_COUNT;
        summary := summary || jsonb_build_object(tbl, affected);
    END LOOP;

    -- Customer data in orders and reservations stays for accounting, without PII.
    IF to_regclass('public.menutech_orders') IS NOT NULL THEN
        sets := ARRAY[]::TEXT[];

        IF public.mt_has_column('menutech_orders', 'customer_name') THEN
            sets := sets || 'customer_name = ''Deleted customer''';
        END IF;
        IF public.mt_has_column('menutech_orders', 'customer_phone') THEN
            sets := sets || 'customer_phone = NULL';
        END IF;
        IF public.mt_has_column('menutech_orders', 'customer_email') THEN
            sets := sets || 'customer_email = NULL';
        END IF;
        IF public.mt_has_column('menutech_orders', 'customer_notes') THEN
            sets := sets || 'customer_notes = NULL';
        END IF;
        IF public.mt_has_column('menutech_orders', 'address') THEN
            sets := sets || 'address = NULL';
        END IF;
        IF public.mt_has_column('menutech_orders', 'reference') THEN
            sets := sets || 'reference = NULL';
        END IF;

        IF array_length(sets, 1) > 0 THEN
            EXECUTE 'UPDATE public.menutech_orders SET ' || array_to_string(sets, ', ') || ' WHERE user_id = $1'
               USING target_user_id;
            GET DIAGNOSTICS affected = ROW_COUNT;
            summary := summary || jsonb_build_object('menutech_orders_anonymized', affected);
        END IF;
    END IF;

    IF to_regclass('public.menutech_reservations') IS NOT NULL THEN
        sets := ARRAY[]::TEXT[];

        IF public.mt_has_column('menutech_reservations', 'customer_name') THEN
            sets := sets || 'customer_name = ''Deleted customer''';
        END IF;
        IF public.mt_has_column('menutech_reservations', 'customer_phone') THEN
            sets := sets || 'customer_phone = NULL';
        END IF;
        IF public.mt_has_column('menutech_reservations', 'customer_email') THEN
            sets := sets || 'customer_email = NULL';
        END IF;
        IF public.mt_has_column('menutech_reservations', 'comments') THEN
            sets := sets || 'comments = NULL';
        END IF;

        IF array_length(sets, 1) > 0 THEN
            EXECUTE 'UPDATE public.menutech_reservations SET ' || array_to_string(sets, ', ') || ' WHERE user_id = $1'
               USING target_user_id;
            GET DIAGNOSTICS affected = ROW_COUNT;
            summary := summary || jsonb_build_object('menutech_reservations_anonymized', affected);
        END IF;
    END IF;

    RETURN summary;
END;
$$;

CREATE OR REPLACE FUNCTION public.mt_purge_account_profile(target_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    caller_role TEXT;
    affected    INT;
BEGIN
    caller_role := public.mt_account_admin_role();

    IF caller_role <> 'SERVICE_ROLE' AND target_user_id = auth.uid() THEN
        RAISE EXCEPTION 'You cannot delete your own account';
    END IF;

    DELETE FROM public.profiles WHERE id = target_user_id;
    GET DIAGNOSTICS affected = ROW_COUNT;

    RETURN jsonb_build_object('profile_deleted', affected > 0);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mt_has_column(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.mt_account_admin_role() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.mt_purge_account_content(UUID) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.mt_purge_account_profile(UUID) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.mt_has_column(TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.mt_account_admin_role() TO service_role;
GRANT EXECUTE ON FUNCTION public.mt_purge_account_content(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.mt_purge_account_profile(UUID) TO service_role;
