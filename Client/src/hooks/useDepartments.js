import { useCallback, useEffect, useState } from 'react';
import departmentsApi from '../api/departments.api.js';

// Company departments (any member may list them). Failures leave an empty list.
function useDepartments() {
  const [departments, setDepartments] = useState([]);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setDepartments(await departmentsApi.list());
    } catch {
      setDepartments([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  return { departments, loading, reload };
}

export default useDepartments;
