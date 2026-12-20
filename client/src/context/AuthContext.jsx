import React, { createContext, useContext, useState, useEffect } from 'react';
import api from '../services/api';

const AuthContext = createContext(null);

const readSavedUser = () => {
  try {
    const savedUser = localStorage.getItem('taskforge_user');
    return savedUser ? JSON.parse(savedUser) : null;
  } catch {
    localStorage.removeItem('taskforge_user');
    return null;
  }
};

const persistSession = (userData, tokens) => {
  localStorage.setItem('taskforge_token', tokens.accessToken);
  if (tokens.refreshToken) {
    localStorage.setItem('taskforge_refresh_token', tokens.refreshToken);
  }
  localStorage.setItem('taskforge_user', JSON.stringify(userData));
};

const clearSession = () => {
  localStorage.removeItem('taskforge_token');
  localStorage.removeItem('taskforge_refresh_token');
  localStorage.removeItem('taskforge_user');
};

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(readSavedUser);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const initAuth = async () => {
      const token = localStorage.getItem('taskforge_token');
      if (token) {
        try {
          const res = await api.get('/auth/me');
          if (res.success && res.data?.user) {
            setUser(res.data.user);
            localStorage.setItem('taskforge_user', JSON.stringify(res.data.user));
          } else {
            setUser(null);
            clearSession();
          }
        } catch (err) {
          console.error('Session validation failed:', err.message);
          setUser(null);
          clearSession();
        }
      }
      setLoading(false);
    };

    initAuth();
  }, []);

  const login = async (email, password) => {
    const res = await api.post('/auth/login', { email, password });
    if (!res?.success || !res.data?.tokens?.accessToken || !res.data?.user) {
      throw new Error(res?.error?.message || 'Unexpected login response from server');
    }
    const { user: userData, tokens } = res.data;
    setUser(userData);
    persistSession(userData, tokens);
    return userData;
  };

  const register = async (name, email, password, role = 'USER') => {
    const res = await api.post('/auth/register', { name, email, password, role });
    if (!res?.success || !res.data?.tokens?.accessToken || !res.data?.user) {
      throw new Error(res?.error?.message || 'Unexpected registration response from server');
    }
    const { user: userData, tokens } = res.data;
    setUser(userData);
    persistSession(userData, tokens);
    return userData;
  };

  const logout = async () => {
    try {
      await api.post('/auth/logout');
    } catch {
      // Ignore logout API error if network fails
    } finally {
      setUser(null);
      clearSession();
    }
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, register, logout }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
